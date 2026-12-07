import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startFakes } from './fake-providers.js';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/app.js';
import { parseAnswer } from '../public/logic.js';

let fakes;
const servers = [];
const logs = [];

async function startApp(env = {}) {
  const app = createApp(loadConfig({ ...fakes.env, ...env }), { log: (m) => logs.push(m) });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

async function answer(base, settings = {}, question = 'How do you protect our data? SECRETWORD') {
  const res = await fetch(`${base}/api/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question, recent: ['one', 'two', 'three', 'four'], settings })
  });
  const events = (await res.text()).trim().split('\n\n').map((block) => {
    const [, event, data] = block.match(/^event: (.*)\ndata: (.*)$/);
    return { event, data: JSON.parse(data) };
  });
  let text = '';
  for (const e of events) {
    if (e.event === 'reset') text = '';
    if (e.event === 'chunk') text += e.data.text;
  }
  return { events, text, last: events.at(-1), parsed: parseAnswer(text) };
}

before(async () => { fakes = await startFakes(); });
after(() => { servers.forEach((s) => { s.closeAllConnections(); s.close(); }); fakes.close(); });
beforeEach(() => { delete fakes.modes['slow-one']; delete fakes.modes['quick-one']; Object.assign(fakes.modes, { google: 'ok', claude: 'ok' }); fakes.seen.length = 0; logs.length = 0; });

test('streams the first choice and sends only the last three lines', async () => {
  const r = await answer(await startApp());
  assert.equal(r.last.event, 'done');
  assert.equal(r.last.data.fallback, false);
  assert.ok(r.events.filter((e) => e.event === 'chunk').length > 3);
  assert.equal(r.parsed.points.length, 3);
  assert.equal(r.parsed.check, true);
  const sent = fakes.seen[0].body;
  assert.match(sent.contents[0].parts[0].text, /EARLIER: two \/ three \/ four\nQUESTION:/);
  assert.equal(sent.generationConfig.thinkingConfig.thinkingLevel, 'minimal');
  assert.equal(fakes.seen.length, 1);
});

test('format, tone and instructions reach the prompt', async () => {
  await answer(await startApp(), {
    format: 'script', tone: 'plain',
    instructions: 'I am a solutions architect. Keep it under 5 pointers.'
  });
  const system = fakes.seen[0].body.systemInstruction.parts[0].text;
  assert.match(system, /short spoken script/); // format: script
  assert.match(system, /non-technical person/i); // tone: plain
  assert.match(system, /What the user told you about themselves/); // the instructions block
  assert.match(system, /I am a solutions architect\. Keep it under 5 pointers\./);
  assert.match(system, /where it conflicts with the style rules above, this wins/);
});

test('the user role frames the prompt, known or custom', async () => {
  await answer(await startApp(), { role: 'cto' });
  assert.match(fakes.seen[0].body.systemInstruction.parts[0].text, /helping a CTO/);

  fakes.seen.length = 0;
  await answer(await startApp(), { role: 'Data Engineer' });
  assert.match(fakes.seen[0].body.systemInstruction.parts[0].text, /helping a Data Engineer/);

  fakes.seen.length = 0;
  await answer(await startApp(), {}); // no role set
  assert.doesNotMatch(fakes.seen[0].body.systemInstruction.parts[0].text, /You are helping/);
});

test('bad control values fall back to safe defaults in the prompt', async () => {
  await answer(await startApp(), { format: 'nonsense', tone: 'bogus', instructions: '' });
  const system = fakes.seen[0].body.systemInstruction.parts[0].text;
  assert.match(system, /Reply as short notes/); // default format: pointers
  assert.match(system, /technical architect/); // default tone: architect
  assert.doesNotMatch(system, /What the user told you/); // no empty instructions block
});

test('Claude as first choice sends thinking off and low effort', async () => {
  const r = await answer(await startApp(), { primary: 'claude', fallback: 'google', length: 'detailed' });
  assert.match(r.parsed.points[0], /Claude/);
  const sent = fakes.seen[0].body;
  assert.equal(sent.model, 'claude-haiku-5-5');
  assert.deepEqual(sent.thinking, { type: 'disabled' });
  assert.deepEqual(sent.output_config, { effort: 'low' });
  assert.match(sent.system, /At most 10 pointers/);
});

test('missing first key falls back', async () => {
  const r = await answer(await startApp({ GOOGLE_API_KEY: '' }));
  assert.equal(r.last.data.fallback, true);
  assert.match(r.parsed.points[0], /Claude/);
});

for (const mode of ['error', 'junk', 'cut']) {
  test(`first choice "${mode}" falls back cleanly`, async () => {
    fakes.modes.google = mode;
    const r = await answer(await startApp());
    assert.equal(r.last.event, 'done');
    assert.equal(r.last.data.fallback, true);
    assert.match(r.parsed.points[0], /Claude/);
    assert.doesNotMatch(r.text, /Gemini|paragraph/);
  });
}

test('slow first choice is dropped at the timeout', async () => {
  fakes.modes.google = 'slow';
  const started = Date.now();
  const r = await answer(await startApp(), { timeout: 0.5 });
  assert.equal(r.last.data.fallback, true);
  assert.ok(Date.now() - started < 3000);
});

test('slow first choice is kept when there is no usable fallback', async () => {
  fakes.modes.google = 'slow';
  const r = await answer(await startApp({ ANTHROPIC_API_KEY: '' }), { timeout: 0.5 });
  assert.equal(r.last.event, 'done');
  assert.equal(r.last.data.fallback, false);
});

for (const mode of ['slow', 'error']) {
  test(`a second Google model answers when the first is "${mode}"`, async () => {
    fakes.modes['slow-one'] = mode;
    const base = await startApp({ GOOGLE_MODEL: 'slow-one', GOOGLE_BACKUP_MODEL: 'quick-one', GOOGLE_HEDGE_MS: '200' });
    const started = Date.now();
    const r = await answer(base);
    assert.equal(r.last.event, 'done');
    assert.equal(r.last.data.fallback, false);
    assert.equal(r.parsed.points.length, 3);
    assert.ok(Date.now() - started < 3000);
  });
}

test('a mid-stream break keeps a usable partial when no fallback is left', async () => {
  // The only Google model is cut off part way through, after it has written usable pointers,
  // and there is no Anthropic key. The partial answer should be kept, not blanked.
  fakes.modes.google = 'cut';
  const r = await answer(await startApp({ GOOGLE_API_KEY: 'fake', ANTHROPIC_API_KEY: '' }), { fallback: 'none' });
  assert.equal(r.last.event, 'done');
  assert.equal(r.last.data.fallback, false);
  assert.ok(r.parsed.points.length >= 1);
});

test('both keys missing reports "No model answered"', async () => {
  const r = await answer(await startApp({ GOOGLE_API_KEY: '', ANTHROPIC_API_KEY: '' }));
  assert.equal(r.last.event, 'failed');
  assert.equal(r.last.data.message, 'No model answered');
  assert.equal(fakes.seen.length, 0);
});

test('no fallback means only one model is tried', async () => {
  fakes.modes.google = 'error';
  const r = await answer(await startApp(), { fallback: 'none' });
  assert.equal(r.last.event, 'failed');
  assert.equal(fakes.seen.length, 1);
});

test('logs never contain transcript text, even for a malformed request', async () => {
  const base = await startApp();
  fakes.modes.google = 'error';
  await answer(base);
  const bad = await fetch(`${base}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"question": SECRETWORD' });
  assert.equal(bad.status, 400);
  assert.ok(logs.length > 0);
  assert.doesNotMatch(logs.join('\n'), /SECRETWORD|protect/);
});

test('the drawing library is served by the app itself', async () => {
  const res = await fetch(`${await startApp()}/vendor/mermaid.js`);
  assert.equal(res.status, 200);
  assert.ok((await res.arrayBuffer()).byteLength > 100000);
});

test('empty question is rejected and the page is served', async () => {
  const base = await startApp();
  const res = await fetch(`${base}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 400);
  assert.match(await (await fetch(base)).text(), /Meeting Reference Panel/);
});

async function interview(base, body) {
  const res = await fetch(`${base}/api/interview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) return { status: res.status };
  const text = await res.text();
  return { status: res.status, last: text.trim().split('\n\n').at(-1).match(/^event: (.*)/)[1] };
}

test('mock interview: question, feedback and summary are built from the JD and CV', async () => {
  const base = await startApp();
  const common = { jd: 'JDSECRET Senior architect, Azure, microservices', cv: 'CVSECRET ten years of .NET', total: 5, kind: 'technical', level: 'hard', role: 'Architect' };
  const q = await interview(base, { ...common, mode: 'question', number: 2, history: [{ q: 'Tell me about yourself', a: 'I build systems', score: 6 }] });
  assert.equal(q.last, 'done');
  const sent = fakes.seen[0].body;
  const prompt = `${sent.systemInstruction?.parts?.[0]?.text ?? ''}${sent.contents[0].parts[0].text}`;
  assert.match(prompt, /question 2 of 5/);
  assert.match(prompt, /JDSECRET/);
  assert.match(prompt, /CVSECRET/);
  assert.match(prompt, /Tell me about yourself/);

  const f = await interview(base, { ...common, mode: 'feedback', question: 'Why microservices?', answer: 'For scale' });
  assert.equal(f.last, 'done');
  assert.equal((await interview(base, { ...common, mode: 'feedback', question: 'Why?' })).status, 400); // no answer
  assert.equal((await interview(base, { ...common, mode: 'summary', history: [] })).status, 400); // nothing to sum up
  assert.equal((await interview(base, { ...common, mode: 'summary', history: [{ q: 'a', a: 'b', score: 5 }] })).last, 'done');
  assert.equal((await interview(base, { mode: 'question' })).status, 400); // no JD or CV
  assert.equal((await interview(base, { ...common, mode: 'bogus' })).status, 400);
});

test('mock interview text never reaches the logs', async () => {
  const base = await startApp();
  fakes.modes.google = 'error';
  await interview(base, { jd: 'JDSECRET', cv: 'CVSECRET', mode: 'feedback', question: 'QSECRET', answer: 'ASECRET' });
  assert.ok(logs.length > 0);
  assert.doesNotMatch(logs.join('\n'), /JDSECRET|CVSECRET|QSECRET|ASECRET/);
});

test('gap report needs both texts; follow-up and gaps reach the prompts', async () => {
  const base = await startApp();
  const both = { jd: 'JD Kubernetes lead', cv: 'CV .NET dev', total: 4 };
  assert.equal((await interview(base, { ...both, mode: 'gaps' })).last, 'done');
  assert.equal((await interview(base, { jd: 'only jd', mode: 'gaps' })).status, 400);
  const promptOf = (i) => { const b = fakes.seen[i].body; return `${b.systemInstruction?.parts?.[0]?.text ?? ''}${b.contents[0].parts[0].text}`; };
  assert.match(promptOf(0), /Strong match/);
  await interview(base, { ...both, mode: 'question', number: 1, gaps: 'GAPSECRET Kubernetes' });
  assert.match(promptOf(1), /GAPSECRET/);
  await interview(base, { ...both, mode: 'feedback', question: 'Why?', answer: 'Because.' });
  assert.match(promptOf(2), /Follow-up:/);
  await interview(base, { ...both, mode: 'feedback', question: 'Why?', answer: 'Because.', followUp: true });
  assert.doesNotMatch(promptOf(3), /- Follow-up:/);
});

test('interview style reaches the prompts, and an unknown style falls back', async () => {
  const base = await startApp();
  const both = { jd: 'JD role', cv: 'CV person', mode: 'question', number: 1 };
  const promptOf = (i) => { const b = fakes.seen[i].body; return `${b.systemInstruction?.parts?.[0]?.text ?? ''}${b.contents[0].parts[0].text}`; };
  await interview(base, { ...both, style: 'phone' });
  assert.match(promptOf(0), /phone screen/);
  await interview(base, { ...both, style: 'nonsense' });
  assert.match(promptOf(1), /hiring manager interview/);
  await interview(base, { ...both, mode: 'summary', style: 'deep', history: [{ q: 'q', a: 'a', score: 5 }] });
  assert.match(promptOf(2), /technical deep-dive/);
});

test('question bank needs both texts, questions to ask needs the job description', async () => {
  const base = await startApp();
  const promptOf = (i) => { const b = fakes.seen[i].body; return `${b.systemInstruction?.parts?.[0]?.text ?? ''}${b.contents[0].parts[0].text}`; };
  assert.equal((await interview(base, { mode: 'bank', jd: 'JD only' })).status, 400);
  assert.equal((await interview(base, { mode: 'ask', cv: 'CV only' })).status, 400);
  assert.equal((await interview(base, { mode: 'bank', jd: 'JD role', cv: 'CV person', count: 99, gaps: 'GAPX' })).last, 'done');
  assert.match(promptOf(0), /10 questions/);
  assert.match(promptOf(0), /GAPX/);
  assert.equal((await interview(base, { mode: 'ask', jd: 'JD role' })).last, 'done');
  assert.match(promptOf(1), /Do you have any questions for us/);
});

test('settings: keys are saved to the env file, applied live, and never sent back in full', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrp-'));
  const envFile = path.join(dir, '.env');
  fs.writeFileSync(envFile, '# keep me\nPORT=3000\nGOOGLE_MODEL=old-model\n');
  const config = loadConfig({ ...fakes.env, GOOGLE_API_KEY: '', ANTHROPIC_API_KEY: '' });
  const app = createApp(config, { log: (m) => logs.push(m), envFile });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(`${base}/api/config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  let s = await (await fetch(`${base}/api/config`)).json();
  assert.equal(s.googleKey.set, false);
  assert.equal(s.googleModel, 'gemini-3.5-flash');
  assert.equal(s.anthropicModel, 'claude-haiku-5-5');
  assert.equal(s.googleThinking, 'minimal');
  assert.equal(s.anthropicFast, true);

  // No key yet: an answer cannot be made. After saving one it works, with no restart.
  assert.equal((await interview(base, { mode: 'question', jd: 'JD', cv: 'CV' })).last, 'failed');
  const saved = await post({ googleKey: 'AIzaSECRETKEY123456', googleModel: 'gemini-x-1', googleThinking: 'low', anthropicFast: false });
  assert.equal(saved.status, 200);
  const body = JSON.stringify(await saved.json());
  assert.doesNotMatch(body, /AIzaSECRETKEY/);
  assert.match(body, /"hint":"3456"/);
  assert.equal((await interview(base, { mode: 'question', jd: 'JD', cv: 'CV' })).last, 'done');
  assert.match(fakes.seen.at(-1).url, /gemini-x-1/);
  assert.equal(fakes.seen.at(-1).body.generationConfig.thinkingConfig.thinkingLevel, 'low');

  const file = fs.readFileSync(envFile, 'utf8');
  assert.match(file, /# keep me/);
  assert.match(file, /PORT=3000/);
  assert.match(file, /GOOGLE_MODEL=gemini-x-1/);
  assert.match(file, /GOOGLE_API_KEY=AIzaSECRETKEY123456/);
  assert.match(file, /ANTHROPIC_FAST_MODE_FIELDS=0/);
  assert.doesNotMatch(file, /old-model/);
  assert.doesNotMatch(logs.join('\n'), /AIzaSECRET/);

  // A value cannot add lines to the file or carry odd characters.
  const lineBreak = String.fromCharCode(10);
  assert.equal((await post({ googleKey: `abcdefghijk${lineBreak}EVIL=1` })).status, 400);
  assert.equal((await post({ googleModel: `m${lineBreak}EVIL=1` })).status, 400);
  assert.equal((await post({ googleThinking: 'extreme' })).status, 400);
  assert.equal((await post({})).status, 400);
  assert.doesNotMatch(fs.readFileSync(envFile, 'utf8'), /EVIL/);

  // Reset puts the defaults back; removing a key empties it.
  s = await (await post({ resetModels: true, clearGoogleKey: true })).json();
  assert.equal(s.googleModel, 'gemini-3.5-flash');
  assert.equal(s.googleThinking, 'minimal');
  assert.equal(s.anthropicFast, true);
  assert.equal(s.googleKey.set, false);
  assert.match(fs.readFileSync(envFile, 'utf8'), /GOOGLE_API_KEY=\r?\n/);
});

test('settings: a request that is not from this computer is refused', async () => {
  const http = await import('node:http');
  const base = await startApp();
  const { port } = new URL(base);
  const ask = (headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/config', headers }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(await ask({ host: 'evil.example' }), 403);
  assert.equal(await ask({ host: `127.0.0.1:${port}`, origin: 'http://evil.example' }), 403);
  assert.equal(await ask({ host: `127.0.0.1:${port}` }), 200);
});

test('settings: the key test reports which provider works', async () => {
  const base = await startApp();
  fakes.modes.claude = 'error';
  const res = await (await fetch(`${base}/api/config/test`, { method: 'POST' })).json();
  assert.equal(res.google.ok, true);
  assert.equal(res.claude.ok, false);
  assert.match(res.claude.reason, /http 401/);
});

test('post-meeting summary: needs questions, sees them, and never logs them', async () => {
  const base = await startApp();
  const post = (body) => fetch(`${base}/api/summary`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ entries: [] })).status, 400);
  const ok = await post({ title: 'Acme review', to: 'Sam', tone: 'formal', entries: [{ q: 'QSECRET how do you encrypt data?', a: 'ASECRET Use AES-256.' }] });
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /event: done/);
  const b = fakes.seen.at(-1).body;
  const prompt = `${b.systemInstruction.parts[0].text}${b.contents[0].parts[0].text}`;
  assert.match(prompt, /QSECRET/);
  assert.match(prompt, /ASECRET/);
  assert.match(prompt, /formal and polished/);
  assert.match(prompt, /to Sam/);
  fakes.modes.google = 'error';
  fakes.modes.claude = 'error';
  await post({ entries: [{ q: 'QSECRET again', a: '' }] });
  assert.doesNotMatch(logs.join('\n'), /QSECRET|ASECRET/);
});
