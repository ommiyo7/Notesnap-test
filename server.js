import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

// Load .env if present (Node 20.12+ built-in)
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch {
  // .env is optional; environment variables may be set directly
}

const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const MAX_BODY_BYTES = 14 * 1024 * 1024; // ~10MB image after base64 expansion

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const SAMPLE_FALLBACK_RESULT = {
  title: 'Cedar & Bean Roasters — Team Coffee Receipt ($35.15)',
  summary:
    'Receipt from Cedar & Bean Roasters dated Dec 04, 2026 for 2x Oat Cortado ($9.50), 1x Almond Croissant ($4.75), and 1x Whole Bean Espresso 12oz ($18.00), totaling $35.15 including $2.90 tax. Includes a handwritten reminder to reimburse the team coffee purchase.',
  action_items: [
    'Email a photo of this $35.15 Cedar & Bean Roasters receipt to finance@acme.io by Friday.',
    'Submit an expense reimbursement request under the team coffee category for $35.15.',
    'Keep the receipt copy until the finance reimbursement confirmation is received.',
  ],
};

const NOTE_SNAP_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: {
      type: Type.STRING,
      description: 'A short, clear title describing the note or receipt (max ~10 words).',
    },
    summary: {
      type: Type.STRING,
      description:
        'A concise 1-3 sentence summary capturing the key details, amounts, dates, or ideas from the image.',
    },
    action_items: {
      type: Type.ARRAY,
      description: 'Exactly 3 concrete, actionable next steps based on the note or receipt.',
      items: { type: Type.STRING },
      minItems: 3,
      maxItems: 3,
    },
  },
  required: ['title', 'summary', 'action_items'],
};

const EXTRACTION_PROMPT = [
  'You are NoteSnap, an assistant that turns photos of handwritten notes, sticky notes, whiteboards, or receipts into clean structured JSON.',
  'Inspect the provided image carefully and extract:',
  '1. title: A crisp, descriptive title for the note or receipt.',
  '2. summary: A concise summary (1-3 sentences) capturing the main takeaway, key figures, dates, vendors, or topics.',
  '3. action_items: Exactly 3 specific, practical action items the user should take next based on the image content.',
  'Return strictly valid JSON matching the schema with no markdown fences.',
].join('\n');

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Image payload is too large (max 10 MB).'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON request body.'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function normalizeNoteSnapPayload(raw) {
  const title =
    typeof raw?.title === 'string' && raw.title.trim()
      ? raw.title.trim()
      : 'Untitled Note';

  const summary =
    typeof raw?.summary === 'string' && raw.summary.trim()
      ? raw.summary.trim()
      : 'Extracted details from the uploaded image.';

  const items = Array.isArray(raw?.action_items)
    ? raw.action_items
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean)
    : [];

  while (items.length < 3) {
    items.push(
      items.length === 0
        ? 'Review the captured note or receipt details for accuracy.'
        : items.length === 1
          ? 'File or archive this image in your records.'
          : 'Follow up on any dates or tasks mentioned in the image.'
    );
  }

  return {
    title,
    summary,
    action_items: items.slice(0, 3),
  };
}

async function analyzeWithGemini({ apiKey, mimeType, base64Data }) {
  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model: DEFAULT_MODEL,
    contents: [
      {
        inlineData: {
          mimeType,
          data: base64Data,
        },
      },
      {
        text: EXTRACTION_PROMPT,
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: NOTE_SNAP_SCHEMA,
      temperature: 0.2,
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }

  const parsed = JSON.parse(text);
  return normalizeNoteSnapPayload(parsed);
}

async function handleAnalyze(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const { imageBase64, mimeType, isSample } = body || {};
  const headerKey = typeof req.headers['x-gemini-api-key'] === 'string'
    ? req.headers['x-gemini-api-key'].trim()
    : '';
  const apiKey = headerKey || (process.env.GEMINI_API_KEY || '').trim();

  if (!imageBase64 || typeof imageBase64 !== 'string') {
    return sendJson(res, 400, { error: 'Missing imageBase64 in request body.' });
  }

  const normalizedMime = typeof mimeType === 'string' ? mimeType.toLowerCase().trim() : '';
  if (!ALLOWED_MIME_TYPES.has(normalizedMime)) {
    return sendJson(res, 400, {
      error: `Unsupported image type "${normalizedMime || 'unknown'}". Please upload a PNG, JPG, WebP, or GIF image.`,
    });
  }

  const cleanBase64 = imageBase64.replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleanBase64) {
    return sendJson(res, 400, { error: 'Image data is empty.' });
  }

  if (!apiKey) {
    if (isSample) {
      return sendJson(res, 200, SAMPLE_FALLBACK_RESULT, {
        'X-NoteSnap-Source': 'sample-fallback',
        'X-NoteSnap-Model': DEFAULT_MODEL,
      });
    }

    return sendJson(res, 400, {
      code: 'MISSING_API_KEY',
      error:
        'GEMINI_API_KEY is not set on the server. Add GEMINI_API_KEY to .env or paste your Gemini API key in the top-right key button.',
    });
  }

  try {
    const result = await analyzeWithGemini({
      apiKey,
      mimeType: normalizedMime,
      base64Data: cleanBase64,
    });

    return sendJson(res, 200, result, {
      'X-NoteSnap-Source': 'gemini',
      'X-NoteSnap-Model': DEFAULT_MODEL,
    });
  } catch (err) {
    console.error('[NoteSnap] Gemini error:', err);
    const status = err?.status && Number.isInteger(err.status) ? err.status : 502;
    const message =
      err?.message || 'Failed to analyze image with Gemini. Check your API key and try again.';
    return sendJson(res, status >= 400 && status < 600 ? status : 502, {
      error: message,
    });
  }
}

async function serveStatic(reqPath, res) {
  const safePath = path.normalize(reqPath === '/' ? '/index.html' : reqPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = STATIC_MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': data.length,
    });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
  }
}

export { normalizeNoteSnapPayload };

export async function handleRequest(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      hasServerKey: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      model: DEFAULT_MODEL,
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/analyze') {
    return handleAnalyze(req, res);
  }

  if (req.method === 'GET') {
    return serveStatic(url.pathname, res);
  }

  sendJson(res, 405, { error: 'Method not allowed.' });
}

export function createServer() {
  return http.createServer(handleRequest);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const server = createServer();
  server.listen(PORT, () => {
    const hasKey = Boolean((process.env.GEMINI_API_KEY || '').trim());
    console.log(`NoteSnap running at http://localhost:${PORT} (Gemini key ${hasKey ? 'configured' : 'not set'}, model: ${DEFAULT_MODEL})`);
  });
}
