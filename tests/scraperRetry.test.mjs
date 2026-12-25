// Requests and total wait spent on a failing morechildren batch, with fake timers.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function run({ status, idCount = 100, headers = {} }) {
  const stats = { requests: 0, waitedMs: 0 };
  let listener;
  const context = {
    console: { log() {}, warn() {}, error() {} },
    URL, URLSearchParams, Date,
    window: { location: { href: 'https://www.reddit.com/r/test/comments/1/a' } },
    fetch: async () => {
      stats.requests += 1;
      return { ok: false, status, headers: { get: (name) => headers[name.toLowerCase()] ?? null }, json: async () => ({}) };
    },
    setTimeout(callback, ms) { stats.waitedMs += ms; queueMicrotask(callback); return 0; },
    chrome: { i18n: { getMessage: () => '' }, runtime: { onMessage: { addListener(fn) { listener = fn; } } } }
  };
  for (const file of ['redditParser.js', 'redditScraper.js']) {
    vm.runInNewContext(await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8'), context, { filename: file });
  }
  const moreIds = Array.from({ length: idCount }, (_, i) => `id${i}`);
  const result = await new Promise(resolve => listener({ action: 'resumeMoreChildren', moreIds, threadId: 't3_1' }, {}, resolve));
  return { ...stats, failed: result.failedIds.length };
}

const cases = {
  '429, one batch': await run({ status: 429 }),
  '500, one batch': await run({ status: 500 }),
  '403, one batch': await run({ status: 403 }),
  '429, three batches': await run({ status: 429, idCount: 250 }),
  '429 Retry-After 7': await run({ status: 429, headers: { 'retry-after': '7' } }),
  '429 Retry-After 600': await run({ status: 429, headers: { 'retry-after': '600' } })
};
console.log(JSON.stringify(cases));

assert.deepEqual(cases, {
  '429, one batch': { requests: 3, waitedMs: 6000, failed: 100 },
  '500, one batch': { requests: 3, waitedMs: 3000, failed: 100 },
  '403, one batch': { requests: 1, waitedMs: 0, failed: 100 },
  // A persistent 429 stops the queue; every unsent id stays resumable.
  '429, three batches': { requests: 3, waitedMs: 6000, failed: 250 },
  '429 Retry-After 7': { requests: 3, waitedMs: 14000, failed: 100 },
  // Longer than we are willing to wait: give up instead of retrying early.
  '429 Retry-After 600': { requests: 1, waitedMs: 0, failed: 100 }
});

console.log('Scraper retry tests passed!');
