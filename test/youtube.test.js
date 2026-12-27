const test = require('node:test');
const assert = require('node:assert');
const { extractVideoId, fetchTranscriptText } = require('../lib/youtube');

// Fake fetch that returns the given [status, body] responses in order.
function fakeFetch(...responses) {
  return async () => {
    const [status, body] = responses.shift();
    return { status, json: async () => body };
  };
}

const run = (fetchFn) => fetchTranscriptText('abcdefghijk', { apiKey: 'test-key', fetchFn, pollIntervalMs: 0 });

test('extracts id from a live link with extra params', () => {
  assert.strictEqual(extractVideoId('https://www.youtube.com/live/abcdefghijk?si=xyz'), 'abcdefghijk');
});

test('returns normalized text', async () => {
  assert.strictEqual(await run(fakeFetch([200, { content: ' один\n  два ' }])), 'один два');
});

test('polls an asynchronous job until completed', async () => {
  const fetchFn = fakeFetch([202, { jobId: 'j1' }], [200, { status: 'active' }], [200, { status: 'completed', content: 'текст' }]);
  assert.strictEqual(await run(fetchFn), 'текст');
});

test('206 means the video has no subtitles', async () => {
  await assert.rejects(run(fakeFetch([206, {}])), /немає субтитрів/);
});

test('429 is reported as a limit, not as missing subtitles', async () => {
  await assert.rejects(run(fakeFetch([429, {}])), /ліміт/);
});

test('failed job is a service failure', async () => {
  await assert.rejects(run(fakeFetch([202, { jobId: 'j1' }], [200, { status: 'failed', error: 'x' }])), /через сервіс/);
});
