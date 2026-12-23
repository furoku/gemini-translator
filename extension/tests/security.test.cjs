const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const modelPolicy = require('../model-policy.js');
const storageGuard = require('../ui-storage-guard.js');
const siteRegistryUi = require('../site-registry-ui.js');

const makeDummyKey = (ch = '0') => ['AI', 'za', ch.repeat(35)].join('');

function mountContentUiHarness(initialStorage = {}) {
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    url: 'https://x.com/home'
  });
  const store = { ...initialStorage };
  const onChangedListeners = [];
  const calls = {
    scanExistingTweets: 0,
    scanPageContent: 0,
    processQueue: 0,
    resetTranslations: 0,
    openOptions: 0
  };

  const sandbox = {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    Node: dom.window.Node,
    HTMLElement: dom.window.HTMLElement,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    console,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    requestAnimationFrame: (fn) => fn(),
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    globalThis: null,
    chrome: {
      runtime: {
        lastError: null,
        getManifest: () => ({ version: '26.0830.1' }),
        sendMessage: (msg, cb) => {
          if (msg?.type === 'OPEN_OPTIONS_PAGE') calls.openOptions += 1;
          cb?.({ success: true });
        }
      },
      storage: {
        local: {
          get: (keys, cb) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const k of list) {
              if (Object.hasOwn(store, k)) out[k] = store[k];
            }
            if (cb) cb(out);
            return Promise.resolve(out);
          },
          set: (values, cb) => {
            Object.assign(store, values);
            if (cb) cb();
            return Promise.resolve();
          }
        },
        onChanged: {
          addListener: (fn) => onChangedListeners.push(fn)
        }
      }
    },
    loadPageCache: (cb) => cb && cb(),
    scanExistingTweets: () => { calls.scanExistingTweets += 1; },
    scanPageContent: () => { calls.scanPageContent += 1; },
    processQueue: () => { calls.processQueue += 1; },
    resetTranslations: () => { calls.resetTranslations += 1; },
    refreshTranslatedColors: () => {},
    estimateTotalCostUsd: () => 0,
    sumTotalChars: () => 0,
    maybeResetModelStatsAt4am: () => {},
    showToast: () => {},
    isRuntimeAvailable: () => true,
    spaNavigationTimer: null,
    spaNavigationRetryTimers: []
  };
  sandbox.globalThis = sandbox;
  sandbox.window.requestAnimationFrame = sandbox.requestAnimationFrame;

  const ctx = vm.createContext(sandbox);
  const coreSrc = fs.readFileSync(path.join(__dirname, '..', 'content-core.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(__dirname, '..', 'content-ui.js'), 'utf8');
  vm.runInContext(coreSrc, ctx, { filename: 'content-core.js' });
  vm.runInContext(uiSrc, ctx, { filename: 'content-ui.js' });
  vm.runInContext('createPanel();', ctx);

  return {
    dom,
    store,
    calls,
    emitStorageChange: (changes) => {
      for (const [key, diff] of Object.entries(changes)) {
        store[key] = diff.newValue;
      }
      onChangedListeners.forEach((fn) => fn(changes, 'local'));
    }
  };
}

test('retired Gemini model IDs migrate to the current stable Flash-Lite', () => {
  assert.equal(modelPolicy.normalizeModel('gemini-2.0-flash-lite'), modelPolicy.DEFAULT_MODEL);
  assert.equal(modelPolicy.normalizeModel('gemini-3.1-flash-lite-preview'), modelPolicy.DEFAULT_MODEL);
  assert.equal(modelPolicy.normalizeModel('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
  assert.equal(modelPolicy.normalizeModel('gemini-3.1-flash-lite'), 'gemini-3.1-flash-lite');
  assert.equal(modelPolicy.normalizeModel('gemini-2.5-flash-lite'), 'gemini-2.5-flash-lite');
});

test('model migration writes both current and legacy guard keys', async () => {
  const data = { geminiModel: 'gemini-3.1-flash-lite-preview' };
  const storage = {
    async get(keys) {
      return Object.fromEntries(keys.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]));
    },
    async set(values) {
      Object.assign(data, values);
    }
  };
  const model = await modelPolicy.migrateLocalStorage(storage);
  assert.equal(model, modelPolicy.DEFAULT_MODEL);
  assert.equal(data.geminiModel, modelPolicy.DEFAULT_MODEL);
  assert.equal(data.geminiModelMigratedTo35FlashLite, true);
  assert.equal(data.geminiModelMigratedTo25FlashLite, true);
});

test('site settings reject hostile hosts and neutralize markup in selectors', () => {
  assert.equal(storageGuard.sanitizeHost('https://Example.COM/path'), 'example.com');
  assert.equal(storageGuard.sanitizeHost('x.com" onmouseover="alert(1)'), '');
  assert.equal(storageGuard.sanitizeSelectorText('</textarea><img src=x>'), '＜/textarea>＜img src=x>');
});

test('site registry rendering treats every stored value as text', () => {
  const dom = new JSDOM('<div id="root"></div>');
  const root = dom.window.document.getElementById('root');
  siteRegistryUi.render({
    document: dom.window.document,
    root,
    registry: [{ host: 'example.com', enabled: true }],
    rules: [{ host: 'example.com', include: '</textarea><img src=x>', exclude: '<script>alert(1)</script>' }],
    hostMatches: (a, b) => a === b
  });

  assert.equal(root.querySelectorAll('img,script').length, 0);
  assert.equal(root.querySelector('[data-site-include]').value, '</textarea><img src=x>');
  assert.equal(root.querySelector('[data-site-exclude]').value, '<script>alert(1)</script>');
  assert.equal(root.querySelector('.site-host').textContent, 'example.com');
});

test('first-time API key registration restores auto-translate toggle and starts scanning without DOM key exposure', () => {
  const dummyKey = makeDummyKey('0');
  const { dom, calls, emitStorageChange } = mountContentUiHarness({});
  const doc = dom.window.document;

  const onboard = doc.getElementById('gx-onboard');
  const statusEl = doc.getElementById('gx-apikey-status');
  const toggle = doc.getElementById('gx-toggle');

  assert.equal(onboard.style.display, 'block');
  assert.equal(doc.getElementById('gemini-x-panel').style.right, '12px');
  assert.equal(statusEl.textContent, '未設定');
  assert.equal(toggle.checked, false);
  assert.equal(doc.querySelectorAll('#gx-apikey, #gx-onboard-key, input[type="password"]').length, 0);
  assert.equal(calls.scanExistingTweets, 0);

  doc.getElementById('gx-onboard-open-options').click();
  assert.equal(calls.openOptions, 1);

  emitStorageChange({ geminiApiKey: { oldValue: '', newValue: dummyKey } });

  assert.equal(onboard.style.display, 'none');
  assert.equal(statusEl.textContent, '設定済み');
  assert.equal(toggle.checked, true);
  assert.equal(calls.scanExistingTweets, 1);
  assert.equal(calls.scanPageContent, 1);
  assert.equal(calls.processQueue, 1);
  assert.equal(doc.documentElement.outerHTML.includes(dummyKey), false);
});

test('registering API key respects explicit isAutoTranslateEnabled=false preference', () => {
  const dummyKey = makeDummyKey('1');
  const { dom, calls, emitStorageChange } = mountContentUiHarness({ isAutoTranslateEnabled: false });
  const doc = dom.window.document;

  const onboard = doc.getElementById('gx-onboard');
  const statusEl = doc.getElementById('gx-apikey-status');
  const toggle = doc.getElementById('gx-toggle');

  assert.equal(toggle.checked, false);

  emitStorageChange({ geminiApiKey: { oldValue: '', newValue: dummyKey } });

  assert.equal(onboard.style.display, 'none');
  assert.equal(statusEl.textContent, '設定済み');
  assert.equal(toggle.checked, false);
  assert.equal(calls.scanExistingTweets, 0);
  assert.equal(calls.scanPageContent, 0);
  assert.equal(calls.processQueue, 0);
});

test('clearing stored API key disables toggle and resets status to 未設定', () => {
  const dummyKey = makeDummyKey('2');
  const { dom, emitStorageChange } = mountContentUiHarness({
    geminiApiKey: dummyKey,
    isAutoTranslateEnabled: true
  });
  const doc = dom.window.document;

  const statusEl = doc.getElementById('gx-apikey-status');
  const toggle = doc.getElementById('gx-toggle');

  assert.equal(statusEl.textContent, '設定済み');
  assert.equal(toggle.checked, true);

  emitStorageChange({ geminiApiKey: { oldValue: dummyKey, newValue: '' } });

  assert.equal(statusEl.textContent, '未設定');
  assert.equal(toggle.checked, false);
});
