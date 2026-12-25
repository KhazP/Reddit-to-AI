// An AI page with no pending paste must do nothing, and the old `redditThreadData`
// copy is cleared once on update without touching anything else the user saved.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const legacyThread = { post: { title: 'Old thread', subreddit: 'test', images: [] }, comments: [] };

// 1. aiPaster: a leftover legacy thread is never read, built into a prompt or pasted.
{
  const domCalls = [];
  const messages = [];
  let start = null;
  const context = {
    console: { log() {}, warn() {}, error() {} },
    Date,
    sessionStorage: { getItem: () => null, setItem() {} },
    setTimeout(callback) { start ??= callback; return 0; },
    clearTimeout() {},
    location: { hostname: 'chatgpt.com', href: 'https://chatgpt.com/' },
    window: { location: { hostname: 'chatgpt.com', href: 'https://chatgpt.com/' } },
    document: new Proxy({}, { get(_target, name) { domCalls.push(name); return () => null; } }),
    t: () => '',
    chrome: {
      runtime: {
        lastError: null,
        sendMessage(message, callback) { messages.push(message.action); callback({ payload: null }); }
      },
      storage: {
        // Both call styles: the extension uses promises and callbacks.
        local: { get: async (_keys, cb) => { const res = { redditThreadData: legacyThread }; cb?.(res); return res; } },
        sync: { get: async (_keys, cb) => { cb?.({}); return {}; } }
      }
    }
  };
  vm.runInNewContext(await read('../src/aiPaster.js'), context, { filename: 'aiPaster.js' });
  // A paste attempt would wait for an input box forever here, so don't await it alone.
  await Promise.race([start(), new Promise(resolve => globalThis.setTimeout(resolve, 50))]);
  assert.deepEqual(messages, ['getPendingPasteData']);
  assert.deepEqual(domCalls, [], 'the page must not be touched');
}

// 2. Service worker: update removes only the legacy key; install removes nothing.
{
  const seed = () => ({
    redditThreadData: legacyThread,
    redditPreviewData: { data: 1 },
    redditPendingPaste: { pasteId: 'p' },
    scrapeHistory: [{ id: 'h' }],
    directApiConfig: { openai: {} },
    activeBatch: null,
    syncedSelectors: {}
  });
  const local = seed();
  const installed = [];
  const area = (store) => ({
    get(keys, cb) { cb(Object.fromEntries([].concat(keys).map(k => [k, store[k]]))); },
    set(items, cb) { Object.assign(store, items); cb?.(); },
    remove(keys, cb) { [].concat(keys).forEach(k => delete store[k]); cb?.(); },
    clear() { throw new Error('clear() must never be called'); }
  });
  const context = {
    console: { log() {}, debug() {}, warn() {}, error() {} },
    URL, URLSearchParams, Date,
    importScripts() {},
    fetch: async () => { throw new Error('no network in test'); },
    setTimeout: () => 0,
    chrome: {
      i18n: { getMessage: () => '' },
      runtime: {
        lastError: null,
        onInstalled: { addListener(fn) { installed.push(fn); } },
        onMessage: { addListener() {} },
        sendMessage(_message, cb) { cb?.({}); },
        getURL: (path) => path
      },
      tabs: { create: async () => ({}) },
      storage: { local: area(local), session: area({}), sync: area({}) }
    }
  };
  vm.runInNewContext(await read('../src/service_worker.js'), context, { filename: 'service_worker.js' });

  installed.forEach(fn => fn({ reason: 'install' }));
  assert.deepEqual(local, seed());

  installed.forEach(fn => fn({ reason: 'update' }));
  const expected = seed();
  delete expected.redditThreadData;
  assert.deepEqual(local, expected);
}

console.log('No-pending-paste tests passed!');
