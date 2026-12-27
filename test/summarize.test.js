const test = require('node:test');
const assert = require('node:assert');

process.env.ANTHROPIC_API_KEY ||= 'test-key';
const { adviseForProjects } = require('../lib/summarize');

test('без опису проєктів поради не запитуються', async () => {
  assert.strictEqual(await adviseForProjects('підсумок', undefined), '');
  assert.strictEqual(await adviseForProjects('підсумок', '   '), '');
});
