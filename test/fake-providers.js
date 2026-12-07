// Local stand-ins for the Google and Anthropic streaming APIs, so the real server code can be
// exercised without keys. Behaviour per provider: 'ok' | 'error' | 'slow' | 'cut' | 'junk'.
import http from 'node:http';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ANSWER = (who) => `- Sample ${who} pointer for testing the panel
- Limit access by role and review it
- Log access and watch for anomalies
CHECK: yes
`;

export async function startFakes(modes = { google: 'ok', claude: 'ok' }) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const who = req.url.includes('streamGenerateContent') ? 'google' : 'claude';
    seen.push({ who, url: req.url, headers: req.headers, body: JSON.parse(body || '{}') });
    // A mode can also be set for one model by its name.
    const mode = Object.entries(modes).find(([name]) => req.url.includes(`/${name}:`))?.[1] ?? modes[who];

    if (mode === 'error') {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end('{"type":"error","error":{"type":"authentication_error","message":"bad key"}}');
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    if (mode === 'slow') await sleep(4000);

    const text = mode === 'junk' ? 'Sorry, here is a paragraph instead.' : ANSWER(who === 'google' ? 'Gemini' : 'Claude');
    const pieces = text.match(/[\s\S]{1,12}/g);
    const event = (type, data) => res.write(`${type ? `event: ${type}\n` : ''}data: ${JSON.stringify(data)}\n\n`);

    if (who === 'claude') {
      event('message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', content: [], model: 'x', usage: { input_tokens: 1, output_tokens: 0 } } });
      event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    }
    for (const [i, piece] of pieces.entries()) {
      if (res.destroyed) return;
      if (mode === 'cut' && i === 5) return res.destroy();
      if (who === 'google') event(null, { candidates: [{ content: { parts: [{ text: piece }] } }] });
      else event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
      await sleep(25);
    }
    if (who === 'claude') {
      event('content_block_stop', { type: 'content_block_stop', index: 0 });
      event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
      event('message_stop', { type: 'message_stop' });
    }
    res.end();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    modes,
    seen,
    env: { GOOGLE_API_KEY: 'fake', GOOGLE_BACKUP_MODEL: '', ANTHROPIC_API_KEY: 'fake', GOOGLE_BASE_URL: url, ANTHROPIC_BASE_URL: url },
    close() { server.closeAllConnections(); server.close(); }
  };
}
