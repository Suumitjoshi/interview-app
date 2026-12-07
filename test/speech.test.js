import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { createSpeechEngine } from '../server/speech/engine.js';
import { hasModel, modelDir } from '../server/speech/model.js';

async function withApp(speech, run) {
  const logs = [];
  const app = createApp(loadConfig({}), { speech, log: (m) => logs.push(m) });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const post = (query, body) => fetch(`http://127.0.0.1:${server.address().port}/api/speech${query}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });
  try {
    await run(post, logs);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('audio reaches the engine as samples, and bad requests are refused', async () => {
  const calls = [];
  const speech = { hear: async (...args) => { calls.push(args); return { partial: 'how do', finals: [] }; } };
  await withApp(speech, async (post) => {
    const res = await post('?session=abc&finish=1', new Int16Array([0, 16384, -32768]));
    assert.deepEqual(await res.json(), { partial: 'how do', finals: [] });
    assert.equal(calls[0][0], 'abc');
    assert.deepEqual([...calls[0][1]], [0, 0.5, -1]);
    assert.equal(calls[0][2], true);
    assert.equal((await post('', new Int16Array(10))).status, 400);
  });
});

test('an engine failure is reported without any words in the log', async () => {
  const speech = { hear: async () => { throw new Error('SECRETWORD'); } };
  await withApp(speech, async (post, logs) => {
    assert.equal((await post('?session=abc', new Int16Array(10))).status, 503);
    assert.doesNotMatch(logs.join('\n'), /SECRETWORD/);
  });
});

test('the local model writes down speech', { skip: !hasModel() && 'run npm run get-model' }, async () => {
  const wav = readFileSync(path.join(modelDir(), 'test_wavs', '0.wav'));
  const at = wav.indexOf('data') + 8;
  const samples = Float32Array.from({ length: (wav.length - at) >> 1 }, (_, i) => wav.readInt16LE(at + 2 * i) / 32768);
  const engine = createSpeechEngine();
  try {
    const result = await engine.hear('one', samples, true);
    assert.match(result.finals.join(' '), /your country/i);
  } finally {
    await engine.close();
  }
});
