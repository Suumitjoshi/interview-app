import express from 'express';
import { fileURLToPath } from 'node:url';
import { runChain } from './chain.js';
import { buildPrompt } from './prompt.js';
import { readInterview, buildInterviewPrompt } from './interview.js';
import { readSummary, buildSummaryPrompt } from './summary.js';
import { createSpeechEngine } from './speech/engine.js';
import { googleProvider } from './providers/google.js';
import { anthropicProvider } from './providers/anthropic.js';
import { publicSettings, readSettingsUpdate, applySettings, writeEnvFile, localOnly } from './settings.js';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
const mermaidFile = fileURLToPath(new URL('../node_modules/mermaid/dist/mermaid.min.js', import.meta.url));

// envFile: where keys and models changed in Settings are saved (null keeps them for this run only).
export function createApp(config, { log = () => {}, speech = createSpeechEngine({ log }), envFile = null } = {}) {
  const build = () => ({ google: googleProvider(config.google), claude: anthropicProvider(config.anthropic) });
  let providers = build(); // rebuilt whenever Settings change a key or a model

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    next();
  });
  app.use(express.static(publicDir));
  // Served from here so that drawing diagrams never calls an outside site.
  app.get('/vendor/mermaid.js', (req, res) => res.sendFile(mermaidFile));

  // Mock interview: one question, one marked answer, or the final debrief. Same streaming chain.
  app.post('/api/interview', express.json({ limit: '64kb' }), (req, res) =>
    stream(res, readInterview(req.body), 'job description or CV, and a valid step, are required', buildInterviewPrompt));

  // After a meeting: summary, actions, follow-ups and a draft email, from the questions that were raised.
  app.post('/api/summary', express.json({ limit: '64kb' }), (req, res) =>
    stream(res, readSummary(req.body), 'at least one question is required', buildSummaryPrompt));

  app.post('/api/answer', express.json({ limit: '32kb' }), (req, res) =>
    stream(res, readRequest(req.body), 'question is required', buildPrompt));

  async function stream(res, request, problem, build) {
    if (!request) return res.status(400).json({ error: problem });

    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();
    res.socket?.setNoDelay(true);

    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const send = (event, data) => {
      if (!res.writableEnded && !gone.signal.aborted) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    await runChain({
      providers: request.order.map((id) => providers[id]),
      prompt: build(request),
      firstTokenMs: request.firstTokenMs,
      stallMs: config.stallMs,
      signal: gone.signal,
      send,
      log
    });
    res.end();
  }

  // Model keys and models, changed from the Settings tab. The page never receives a full key.
  app.get('/api/config', localOnly, (req, res) => res.set('Cache-Control', 'no-store').json(publicSettings(config)));

  app.post('/api/config', localOnly, express.json({ limit: '4kb' }), (req, res) => {
    const update = readSettingsUpdate(req.body);
    if (update.error) return res.status(400).json({ error: update.error });
    try {
      if (envFile) writeEnvFile(envFile, update.env);
    } catch {
      log('settings could not be saved to the .env file');
      return res.status(500).json({ error: 'Could not save to the .env file. Check that it is not read-only.' });
    }
    applySettings(config, update.changes);
    providers = build();
    log(`settings changed: ${Object.keys(update.env).join(', ').replace(/_API_KEY/g, '_KEY')}`);
    res.set('Cache-Control', 'no-store').json(publicSettings(config));
  });

  // Sends one tiny request to each provider that has a key, so a wrong key shows up now, not mid-meeting.
  app.post('/api/config/test', localOnly, async (req, res) => {
    const out = {};
    await Promise.all(Object.entries(providers).map(async ([id, provider]) => {
      if (!provider.ready) return void (out[id] = { ready: false });
      const stop = AbortSignal.timeout(12000);
      try {
        for await (const text of provider.stream({ system: 'Reply with the single word ok.', user: 'ping', maxTokens: 16, signal: stop, usable: () => true })) {
          if (text) break;
        }
        out[id] = { ready: true, ok: true, model: provider.model };
      } catch (error) {
        const reason = error?.status ? `http ${error.status}` : error?.name === 'TimeoutError' ? 'no reply in 12 s' : error?.message?.startsWith?.('http ') ? error.message : 'failed';
        out[id] = { ready: true, ok: false, model: provider.model, reason };
      }
    }));
    res.set('Cache-Control', 'no-store').json(out);
  });

  app.get('/api/speech', async (req, res) => {
    try {
      await speech.ready();
      res.json({ ready: true });
    } catch {
      res.status(503).json({ ready: false });
    }
  });

  // Desktop app only: microphone audio in, words out, worked out on this computer. Nothing is stored.
  app.post('/api/speech', express.raw({ type: 'application/octet-stream', limit: '1mb' }), async (req, res) => {
    const session = clean(req.query.session, 64);
    if (!session || !Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'session and audio are required' });
    const samples = Float32Array.from({ length: req.body.length >> 1 }, (_, i) => req.body.readInt16LE(i * 2) / 32768);
    try {
      res.set('Cache-Control', 'no-store').json(await speech.hear(session, samples, req.query.finish === '1'));
    } catch (error) {
      log(`speech to text failed ${error.constructor.name}`);
      res.status(503).json({ error: 'speech to text failed' });
    }
  });

  // The default handler would print the request body, which holds transcript text.
  app.use((error, req, res, next) => {
    log(`request error ${error.status || 500} ${error.type || error.constructor.name}`);
    if (res.headersSent) return res.end();
    res.status(error.status || 500).json({ error: 'bad request' });
  });

  return app;
}

function readRequest(body) {
  const question = clean(body?.question, 2000);
  if (!question) return null;
  const settings = body.settings ?? {};
  const known = (id) => id === 'google' || id === 'claude';
  const primary = known(settings.primary) ? settings.primary : 'google';
  const fallback = settings.fallback === 'none' ? null : known(settings.fallback) ? settings.fallback : 'claude';
  const seconds = Number(settings.timeout);
  const oneOf = (value, allowed, fallbackTo) => (allowed.includes(value) ? value : fallbackTo);
  return {
    question,
    detail: clean(body.detail, 600), // one point of a Long answer to explain in depth
    recent: (Array.isArray(body.recent) ? body.recent : []).slice(-3).map((line) => clean(line, 600)).filter(Boolean),
    length: String(settings.length || 'standard'),
    domain: clean(settings.domain, 100),
    format: oneOf(settings.format, ['pointers', 'script-pointers', 'script'], 'pointers'),
    tone: oneOf(settings.tone, ['plain', 'architect', 'consultative'], 'architect'),
    instructions: clean(settings.instructions, 2000),
    role: clean(settings.role, 60),
    stack: clean(settings.stack, 200),
    background: clean(settings.background, 1500),
    order: [...new Set([primary, fallback].filter(Boolean))],
    firstTokenMs: 1000 * (Number.isFinite(seconds) ? Math.min(10, Math.max(0.5, seconds)) : 2.5)
  };
}

function clean(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}
