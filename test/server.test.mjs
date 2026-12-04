import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleRequest, normalizeNoteSnapPayload } from '../server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function invokeRoute({ method = 'GET', url = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = new Readable({
      read() {
        if (body !== null) {
          this.push(typeof body === 'string' ? body : JSON.stringify(body));
        }
        this.push(null);
      },
    });
    req.method = method;
    req.url = url;
    req.headers = { host: 'localhost:3000', ...headers };

    const chunks = [];
    const resHeaders = {};
    const res = {
      statusCode: 200,
      writeHead(code, hdrs = {}) {
        this.statusCode = code;
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[k.toLowerCase()] = v;
        }
      },
      end(chunk) {
        if (chunk) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        resolve({
          statusCode: this.statusCode,
          headers: resHeaders,
          body: Buffer.concat(chunks),
        });
      },
    };

    handleRequest(req, res).catch(reject);
  });
}

test('GET / serves NoteSnap HTML without a login screen', async () => {
  const res = await invokeRoute({ method: 'GET', url: '/' });
  assert.equal(res.statusCode, 200);
  const html = res.body.toString('utf8');
  assert.ok(html.includes('NoteSnap'));
  assert.ok(html.includes('Try Sample'));
  assert.ok(!html.toLowerCase().includes('sign in'));
});

test('GET /samples/sample-receipt.jpg serves sample image', async () => {
  const res = await invokeRoute({ method: 'GET', url: '/samples/sample-receipt.jpg' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'image/jpeg');
  assert.ok(res.body.length > 10000);
});

test('GET /api/health returns service status', async () => {
  const res = await invokeRoute({ method: 'GET', url: '/api/health' });
  assert.equal(res.statusCode, 200);
  const json = JSON.parse(res.body.toString('utf8'));
  assert.equal(json.ok, true);
  assert.equal(typeof json.hasServerKey, 'boolean');
  assert.equal(json.model, 'gemini-3.5-flash-lite');
});

test('POST /api/analyze with sample returns structured JSON with 3 action_items when no key is set', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const sampleBuf = await fs.readFile(path.join(ROOT_DIR, 'public', 'samples', 'sample-receipt.jpg'));
    const res = await invokeRoute({
      method: 'POST',
      url: '/api/analyze',
      body: {
        imageBase64: sampleBuf.toString('base64'),
        mimeType: 'image/jpeg',
        isSample: true,
      },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['x-notesnap-source'], 'sample-fallback');

    const json = JSON.parse(res.body.toString('utf8'));
    assert.deepEqual(Object.keys(json).sort(), ['action_items', 'summary', 'title']);
    assert.equal(typeof json.title, 'string');
    assert.ok(json.title.length > 0);
    assert.equal(typeof json.summary, 'string');
    assert.ok(json.summary.length > 0);
    assert.ok(Array.isArray(json.action_items));
    assert.equal(json.action_items.length, 3);
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});

test('POST /api/analyze rejects custom upload without API key and unsupported MIME types', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const missingKeyRes = await invokeRoute({
      method: 'POST',
      url: '/api/analyze',
      body: {
        imageBase64: 'AAAA',
        mimeType: 'image/png',
        isSample: false,
      },
    });
    assert.equal(missingKeyRes.statusCode, 400);
    assert.equal(JSON.parse(missingKeyRes.body.toString('utf8')).code, 'MISSING_API_KEY');

    const badMimeRes = await invokeRoute({
      method: 'POST',
      url: '/api/analyze',
      body: {
        imageBase64: 'AAAA',
        mimeType: 'application/pdf',
        isSample: false,
      },
    });
    assert.equal(badMimeRes.statusCode, 400);
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});

test('normalizeNoteSnapPayload guarantees title, summary, and exactly 3 action_items', () => {
  const normalized = normalizeNoteSnapPayload({
    title: '  Meeting Notes  ',
    summary: '  Discussed Q1 launch.  ',
    action_items: ['Send deck', 'Book room', 'Confirm speakers', 'Extra item'],
  });
  assert.deepEqual(normalized, {
    title: 'Meeting Notes',
    summary: 'Discussed Q1 launch.',
    action_items: ['Send deck', 'Book room', 'Confirm speakers'],
  });

  const padded = normalizeNoteSnapPayload({ action_items: ['Only one'] });
  assert.equal(padded.action_items.length, 3);
  assert.equal(padded.title, 'Untitled Note');
});
