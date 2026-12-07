import { keepAliveFetch } from '../http.js';
import { ProviderError } from './error.js';
import { isUsable } from '../usable.js';

export function googleProvider(cfg) {
  return {
    id: 'google',
    name: 'Google Gemini',
    model: cfg.model,
    ready: Boolean(cfg.apiKey),
    async *stream({ system, user, maxTokens, signal, usable }) {
      if (!cfg.apiKey) throw new ProviderError('no key');
      const models = [...new Set([cfg.model, ...(cfg.backupModel || '').split(',').map((m) => m.trim())].filter(Boolean))];
      yield* hedged(models.map((model) => (abort) => request(cfg, model, { system, user, maxTokens, signal: abort })), cfg.hedgeMs, signal, usable);
    }
  };
}

// Google's answer times vary widely. If the first request has sent nothing after `delayMs`,
// or has failed, the next one is started too, and whichever writes first is used. If the chosen
// stream then breaks part way through (a mid-answer 503 is common) before it has produced a usable
// answer, another model that is still running is picked up, so one 503 does not blank the reply.
async function* hedged(starts, delayMs, signal, usable = isUsable) {
  const runs = [];
  const waiting = new Set();
  const launch = () => {
    const abort = new AbortController();
    const iterator = starts[runs.length](AbortSignal.any([signal, abort.signal]));
    const run = { abort, iterator };
    run.first = iterator.next().then((step) => ({ run, step }), (error) => ({ run, error }));
    runs.push(run);
    waiting.add(run);
  };

  let failure;
  try {
    launch();
    for (;;) {
      // Find the next model to have written its first chunk; start more if the leader is slow.
      let winner;
      while (!winner) {
        let timer;
        const more = runs.length < starts.length;
        const contenders = [...waiting].map((run) => run.first);
        if (more) contenders.push(new Promise((resolve) => { timer = setTimeout(resolve, waiting.size ? delayMs : 0, null); }));
        if (!contenders.length) throw failure ?? new ProviderError('no usable answer');
        const result = await Promise.race(contenders);
        clearTimeout(timer);
        if (!result) { launch(); continue; }
        waiting.delete(result.run);
        if (result.error) failure = result.error;
        else if (!result.step.done) winner = result;
      }
      // Buffer the winner's output until it is a usable answer before sending anything, so that if
      // it breaks early we can switch to another model without the client seeing a half answer.
      // Once usable, send the buffer, abort the other runs, and stream the rest.
      const buffer = [];
      let produced = '';
      let sending = false;
      try {
        const first = winner.step.value;
        if (first) { produced += first; buffer.push(first); }
        for (;;) {
          if (!sending && usable(produced)) {
            sending = true;
            for (const run of runs) if (run !== winner.run) run.abort.abort();
          }
          if (sending && buffer.length) yield* buffer.splice(0);
          const { value, done } = await winner.run.iterator.next();
          if (done) break;
          if (value) { produced += value; buffer.push(value); }
        }
        // The stream ended. Send whatever is buffered so a short but complete answer is not lost;
        // the chain still checks it is usable before accepting it.
        if (buffer.length) yield* buffer.splice(0);
        return; // winner finished
      } catch (error) {
        failure = error;
        winner.run.abort.abort();
        // Already streaming a usable answer: the break is downstream's to handle; stop here.
        if (sending) throw error;
        // Nothing was sent yet: pick another model still running, or start one, or give up.
        if (!waiting.size && runs.length >= starts.length) throw failure;
        if (!waiting.size) launch();
      }
    }
  } finally {
    for (const run of runs) run.abort.abort();
  }
}

async function* request(cfg, model, { system, user, maxTokens = 900, signal }) {
  // Low temperature: steady, factual answers.
  const generationConfig = { maxOutputTokens: maxTokens, temperature: 0.2 };
  if (cfg.thinkingLevel) generationConfig.thinkingConfig = { thinkingLevel: cfg.thinkingLevel };

  const url = `${cfg.baseUrl}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const res = await keepAliveFetch(url, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig
    })
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new ProviderError(`http ${res.status}`);
  }

  const decoder = new TextDecoder();
  let buffer = '';
  for await (const bytes of res.body) {
    buffer += decoder.decode(bytes, { stream: true });
    const rows = buffer.split('\n');
    buffer = rows.pop();
    for (const row of rows) yield* textFrom(row);
  }
  yield* textFrom(buffer);
}

function* textFrom(row) {
  if (!row.startsWith('data:')) return;
  const data = JSON.parse(row.slice(5).trim());
  if (data.error) throw new ProviderError(`stream error ${data.error.code ?? ''}`.trim());
  for (const part of data.candidates?.[0]?.content?.parts ?? []) {
    if (part.text && !part.thought) yield part.text;
  }
}
