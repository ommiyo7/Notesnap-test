const SAMPLE_IMAGE_URL = '/samples/sample-receipt.jpg';
const SESSION_KEY_STORAGE = 'notesnap_gemini_api_key';

const els = {
  statusPill: document.getElementById('statusPill'),
  statusText: document.getElementById('statusText'),
  apiKeyToggleBtn: document.getElementById('apiKeyToggleBtn'),
  apiKeyPanel: document.getElementById('apiKeyPanel'),
  apiKeyForm: document.getElementById('apiKeyForm'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  clearApiKeyBtn: document.getElementById('clearApiKeyBtn'),

  trySampleBtn: document.getElementById('trySampleBtn'),
  dropZone: document.getElementById('dropZone'),
  fileInput: document.getElementById('fileInput'),
  dropPlaceholder: document.getElementById('dropPlaceholder'),
  previewContainer: document.getElementById('previewContainer'),
  previewImage: document.getElementById('previewImage'),
  previewMeta: document.getElementById('previewMeta'),
  replaceBtn: document.getElementById('replaceBtn'),
  clearImageBtn: document.getElementById('clearImageBtn'),
  analyzeBtn: document.getElementById('analyzeBtn'),

  resultBadge: document.getElementById('resultBadge'),
  emptyState: document.getElementById('emptyState'),
  loadingState: document.getElementById('loadingState'),
  errorState: document.getElementById('errorState'),
  errorMessage: document.getElementById('errorMessage'),
  errorOpenKeyBtn: document.getElementById('errorOpenKeyBtn'),
  retryBtn: document.getElementById('retryBtn'),
  resultCard: document.getElementById('resultCard'),
  fallbackNotice: document.getElementById('fallbackNotice'),
  cardTitle: document.getElementById('cardTitle'),
  cardSummary: document.getElementById('cardSummary'),
  cardActionList: document.getElementById('cardActionList'),
  toggleJsonBtn: document.getElementById('toggleJsonBtn'),
  copyCardBtn: document.getElementById('copyCardBtn'),
  copyJsonBtn: document.getElementById('copyJsonBtn'),
  rawJsonBox: document.getElementById('rawJsonBox'),
  rawJsonCode: document.getElementById('rawJsonCode'),
};

const state = {
  hasServerKey: false,
  model: 'gemini-3.5-flash-lite',
  imageBase64: null,
  mimeType: null,
  fileName: null,
  isSample: false,
  lastResult: null,
  isAnalyzing: false,
};

function getSessionKey() {
  return (sessionStorage.getItem(SESSION_KEY_STORAGE) || '').trim();
}

function updateStatusPill() {
  const hasAnyKey = state.hasServerKey || Boolean(getSessionKey());
  els.statusPill.classList.remove('ready', 'needs-key');

  if (hasAnyKey) {
    els.statusPill.classList.add('ready');
    els.statusText.textContent = `Gemini Ready · ${state.model}`;
  } else {
    els.statusPill.classList.add('needs-key');
    els.statusText.textContent = 'No API Key (Sample Ready)';
  }
}

async function checkHealth() {
  try {
    const res = await fetch('/api/health');
    if (res.ok) {
      const data = await res.json();
      state.hasServerKey = Boolean(data.hasServerKey);
      if (data.model) state.model = data.model;
    }
  } catch {
    // Keep default state if health check fails transiently
  }
  updateStatusPill();
}

function setResultView(view) {
  els.emptyState.hidden = view !== 'empty';
  els.loadingState.hidden = view !== 'loading';
  els.errorState.hidden = view !== 'error';
  els.resultCard.hidden = view !== 'result';

  if (view !== 'result') {
    els.resultBadge.hidden = true;
  }
}

function showPreview({ dataUrl, fileName, mimeType, isSample }) {
  const base64Part = dataUrl.split(',')[1] || '';
  state.imageBase64 = base64Part;
  state.mimeType = mimeType;
  state.fileName = fileName;
  state.isSample = Boolean(isSample);

  els.previewImage.src = dataUrl;
  els.previewMeta.textContent = fileName;
  els.dropPlaceholder.hidden = true;
  els.previewContainer.hidden = false;
  els.dropZone.classList.add('has-image');
  els.analyzeBtn.disabled = false;
}

function clearImage() {
  state.imageBase64 = null;
  state.mimeType = null;
  state.fileName = null;
  state.isSample = false;
  state.lastResult = null;

  els.fileInput.value = '';
  els.previewImage.removeAttribute('src');
  els.dropPlaceholder.hidden = false;
  els.previewContainer.hidden = true;
  els.dropZone.classList.remove('has-image');
  els.analyzeBtn.disabled = true;
  setResultView('empty');
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(blob);
  });
}

async function handleFileSelection(file) {
  if (!file) return;

  if (!file.type.startsWith('image/')) {
    setResultView('error');
    els.errorMessage.textContent = 'Please choose an image file (PNG, JPG, WebP, GIF, or HEIC).';
    els.errorOpenKeyBtn.hidden = true;
    return;
  }

  if (file.size > 10 * 1024 * 1024) {
    setResultView('error');
    els.errorMessage.textContent = 'Image is larger than 10 MB. Please choose a smaller photo.';
    els.errorOpenKeyBtn.hidden = true;
    return;
  }

  const dataUrl = await blobToDataUrl(file);
  showPreview({
    dataUrl,
    fileName: file.name || 'uploaded-note.png',
    mimeType: file.type,
    isSample: false,
  });

  await analyzeCurrentImage();
}

async function loadAndAnalyzeSample() {
  if (state.isAnalyzing) return;

  try {
    const res = await fetch(SAMPLE_IMAGE_URL);
    if (!res.ok) {
      throw new Error('Could not load sample image.');
    }
    const blob = await res.blob();
    const dataUrl = await blobToDataUrl(blob);

    showPreview({
      dataUrl,
      fileName: 'sample-receipt.jpg (Cedar & Bean Roasters)',
      mimeType: blob.type || 'image/jpeg',
      isSample: true,
    });

    await analyzeCurrentImage();
  } catch (err) {
    setResultView('error');
    els.errorMessage.textContent = err.message || 'Failed to load sample image.';
    els.errorOpenKeyBtn.hidden = true;
  }
}

function renderResultCard(data, source, modelUsed = state.model) {
  state.lastResult = data;

  els.cardTitle.textContent = data.title;
  els.cardSummary.textContent = data.summary;

  els.cardActionList.innerHTML = '';
  data.action_items.forEach((item, idx) => {
    const li = document.createElement('li');
    li.className = 'action-item';

    const label = document.createElement('label');
    label.className = 'action-label';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'action-check';
    checkbox.setAttribute('aria-label', `Action item ${idx + 1}`);
    checkbox.addEventListener('change', () => {
      li.classList.toggle('done', checkbox.checked);
    });

    const span = document.createElement('span');
    span.className = 'action-text';
    span.textContent = item;

    label.appendChild(checkbox);
    label.appendChild(span);
    li.appendChild(label);
    els.cardActionList.appendChild(li);
  });

  els.rawJsonCode.textContent = JSON.stringify(data, null, 2);
  els.rawJsonBox.hidden = true;
  els.toggleJsonBtn.textContent = 'View JSON';
  els.toggleJsonBtn.setAttribute('aria-expanded', 'false');

  const isFallback = source === 'sample-fallback';
  els.fallbackNotice.hidden = !isFallback;
  els.resultBadge.hidden = false;
  els.resultBadge.className = `result-badge ${isFallback ? 'fallback' : 'gemini'}`;
  els.resultBadge.textContent = isFallback
    ? 'Sample Preview'
    : `Gemini Live · ${modelUsed}`;

  setResultView('result');
}

async function analyzeCurrentImage() {
  if (!state.imageBase64 || state.isAnalyzing) return;

  state.isAnalyzing = true;
  els.analyzeBtn.disabled = true;
  els.trySampleBtn.disabled = true;
  setResultView('loading');

  try {
    const headers = {
      'Content-Type': 'application/json',
    };
    const sessionKey = getSessionKey();
    if (sessionKey) {
      headers['x-gemini-api-key'] = sessionKey;
    }

    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        imageBase64: state.imageBase64,
        mimeType: state.mimeType,
        isSample: state.isSample,
      }),
    });

    const payload = await res.json();
    if (!res.ok) {
      const error = new Error(payload.error || 'Analysis failed.');
      error.code = payload.code;
      throw error;
    }

    const source = res.headers.get('X-NoteSnap-Source') || 'gemini';
    const modelUsed = res.headers.get('X-NoteSnap-Model') || state.model;
    renderResultCard(payload, source, modelUsed);
  } catch (err) {
    setResultView('error');
    els.errorMessage.textContent = err.message || 'Something went wrong while analyzing.';
    els.errorOpenKeyBtn.hidden = err.code !== 'MISSING_API_KEY';
  } finally {
    state.isAnalyzing = false;
    els.analyzeBtn.disabled = !state.imageBase64;
    els.trySampleBtn.disabled = false;
  }
}

function toggleKeyDrawer(forceOpen) {
  const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : els.apiKeyPanel.hidden;
  els.apiKeyPanel.hidden = !shouldOpen;
  els.apiKeyToggleBtn.setAttribute('aria-expanded', String(shouldOpen));
  if (shouldOpen) {
    els.apiKeyInput.value = getSessionKey();
    els.apiKeyInput.focus();
  }
}

async function copyWithFeedback(button, text, defaultLabel) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied!';
    setTimeout(() => {
      button.textContent = defaultLabel;
    }, 1500);
  } catch {
    button.textContent = 'Copy failed';
    setTimeout(() => {
      button.textContent = defaultLabel;
    }, 1500);
  }
}

// Event Wiring
els.apiKeyToggleBtn.addEventListener('click', () => toggleKeyDrawer());

els.apiKeyForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const key = els.apiKeyInput.value.trim();
  if (key) {
    sessionStorage.setItem(SESSION_KEY_STORAGE, key);
  } else {
    sessionStorage.removeItem(SESSION_KEY_STORAGE);
  }
  updateStatusPill();
  toggleKeyDrawer(false);
});

els.clearApiKeyBtn.addEventListener('click', () => {
  els.apiKeyInput.value = '';
  sessionStorage.removeItem(SESSION_KEY_STORAGE);
  updateStatusPill();
});

els.errorOpenKeyBtn.addEventListener('click', () => {
  toggleKeyDrawer(true);
});

els.trySampleBtn.addEventListener('click', loadAndAnalyzeSample);
els.analyzeBtn.addEventListener('click', analyzeCurrentImage);
els.retryBtn.addEventListener('click', analyzeCurrentImage);
els.clearImageBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  clearImage();
});

els.replaceBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  els.fileInput.click();
});

els.dropZone.addEventListener('click', () => {
  if (!state.imageBase64) {
    els.fileInput.click();
  }
});

els.dropZone.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && !state.imageBase64) {
    e.preventDefault();
    els.fileInput.click();
  }
});

els.fileInput.addEventListener('change', () => {
  const file = els.fileInput.files?.[0];
  if (file) handleFileSelection(file);
});

els.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropZone.classList.add('dragover');
});

els.dropZone.addEventListener('dragleave', () => {
  els.dropZone.classList.remove('dragover');
});

els.dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropZone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFileSelection(file);
});

document.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) {
        handleFileSelection(file);
        break;
      }
    }
  }
});

els.toggleJsonBtn.addEventListener('click', () => {
  const willShow = els.rawJsonBox.hidden;
  els.rawJsonBox.hidden = !willShow;
  els.toggleJsonBtn.textContent = willShow ? 'Hide JSON' : 'View JSON';
  els.toggleJsonBtn.setAttribute('aria-expanded', String(willShow));
});

els.copyJsonBtn.addEventListener('click', () => {
  if (!state.lastResult) return;
  copyWithFeedback(els.copyJsonBtn, JSON.stringify(state.lastResult, null, 2), 'Copy JSON');
});

els.copyCardBtn.addEventListener('click', () => {
  if (!state.lastResult) return;
  const formatted = [
    state.lastResult.title,
    '',
    state.lastResult.summary,
    '',
    'Action Items:',
    ...state.lastResult.action_items.map((item, i) => `${i + 1}. ${item}`),
  ].join('\n');
  copyWithFeedback(els.copyCardBtn, formatted, 'Copy Card');
});

checkHealth();
