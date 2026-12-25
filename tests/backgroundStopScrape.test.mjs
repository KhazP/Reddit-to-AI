// Stop must end background scrapes: no further requests, nothing saved or delivered.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const URLS = ['https://www.reddit.com/r/test/comments/1/a', 'https://www.reddit.com/r/test/comments/2/b'];
const listing = (moreIds) => [
  { data: { children: [{ data: { title: 'Post', subreddit: 'test', name: 't3_1' } }] } },
  { data: { children: moreIds.length ? [{ kind: 'more', data: { children: moreIds } }] : [] } }
];
const tick = (ms = 20) => new Promise(resolve => globalThis.setTimeout(resolve, ms));

// `stopAt` is the request number during which the user presses Stop. The response
// still arrives, so an abort signal alone is not enough to end the scrape.
async function run({ stopAt, status = 200, moreIds = [], threadUrl = false, stopWhileWaiting = false }) {
  const storage = { local: {}, session: {}, sync: {} };
  const area = (name) => ({
    get(keys, cb) {
      if (keys && typeof keys === 'object' && !Array.isArray(keys)) return cb({ ...keys, ...storage[name] });
      cb(Object.fromEntries([].concat(keys ?? Object.keys(storage[name])).map(k => [k, storage[name][k]])));
    },
    set(items, cb) { Object.assign(storage[name], structuredClone(items)); cb?.(); },
    remove(keys, cb) { [].concat(keys).forEach(k => delete storage[name][k]); cb?.(); }
  });
  let requests = 0;
  let tabs = 0;
  let api;
  const context = {
    console: { log() {}, debug() {}, warn() {}, error() {} },
    URL, URLSearchParams, Date, AbortController,
    importScripts() {},
    fetch: async () => {
      requests += 1;
      if (requests === stopAt && !stopWhileWaiting) await api.stopActiveScrape();
      return {
        ok: status === 200,
        status,
        json: async () => requests === 1 || !moreIds.length ? listing(moreIds) : { json: { data: { things: [] } } }
      };
    },
    // 429 backoff timers never fire: only Stop can end that wait.
    setTimeout: (callback, ms) => {
      if (status !== 429 || ms < 2000) return globalThis.setTimeout(callback, 1);
      if (stopWhileWaiting) globalThis.setTimeout(() => api.stopActiveScrape(), 5);
      return 0;
    },
    clearTimeout() {},
    chrome: {
      i18n: { getMessage: () => '' },
      runtime: {
        lastError: null,
        onInstalled: { addListener() {} },
        onMessage: { addListener() {} },
        sendMessage(_message, cb) { cb?.({}); },
        getURL: (path) => path
      },
      tabs: { create: async () => { tabs += 1; return {}; }, query: async () => [], sendMessage(_id, _m, cb) { cb?.({}); } },
      notifications: { create(_id, _options, cb) { cb?.(); } },
      storage: { local: area('local'), session: area('session'), sync: area('sync') }
    },
    R2AIPrompt: { countComments: () => 0 },
    R2AIServiceWorkerTest: {}
  };
  for (const file of ['redditParser.js', 'service_worker.js']) {
    vm.runInNewContext(await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8'), context, { filename: file });
  }
  api = context.R2AIServiceWorkerTest;
  await api.ready;

  const scrape = threadUrl
    ? api.handleScrapeRequest({ threadUrl: URLS[0] })
    : api.handleBatchScrapeRequest({ batchUrls: URLS });
  const outcome = await Promise.race([
    scrape.then(() => 'completed', error => error.message),
    tick(1000).then(() => 'still running')
  ]);
  await tick();

  return {
    stopped: /stopped by user/.test(outcome),
    requestsAfterStop: requests - stopAt,
    activeBatch: 'activeBatch' in storage.local,
    history: (await api.getHistory()).length,
    preview: Boolean(storage.local.redditPreviewData || storage.session.redditPreviewData),
    tabs
  };
}

const clean = { stopped: true, requestsAfterStop: 0, activeBatch: false, history: 0, preview: false, tabs: 0 };
const cases = {
  'batch, during last thread': await run({ stopAt: 2 }),
  'batch, mid morechildren queue': await run({ stopAt: 2, moreIds: Array.from({ length: 250 }, (_, i) => `id${i}`) }),
  'batch, during the 429 request': await run({ stopAt: 1, status: 429 }),
  'batch, during 429 backoff': await run({ stopAt: 1, status: 429, stopWhileWaiting: true }),
  'thread URL, mid morechildren queue': await run({ stopAt: 2, threadUrl: true, moreIds: Array.from({ length: 250 }, (_, i) => `id${i}`) })
};
console.log(JSON.stringify(cases));
for (const [name, result] of Object.entries(cases)) assert.deepEqual(result, clean, name);

console.log('Background stop tests passed!');
