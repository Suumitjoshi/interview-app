import { ProviderError } from './providers/error.js';
import { isUsable } from './usable.js';

// Try each provider in turn on the same request. A provider is dropped when it errors,
// sends no first words within firstTokenMs, stalls mid-answer, or returns no usable answer.
export async function runChain({ providers, prompt, firstTokenMs, lastWaitMs = 10000, stallMs, signal, send, log = () => {} }) {
  const failed = [];
  const usable = prompt.usable || isUsable;

  for (const [index, provider] of providers.entries()) {
    if (signal.aborted) return;
    // With no usable backup left, giving up early gains nothing, so wait longer.
    const backup = providers.slice(index + 1).some((next) => next.ready);
    const wait = backup ? firstTokenMs : Math.max(firstTokenMs, lastWaitMs);
    send('status', { provider: provider.name, switching: failed.length > 0 });

    const attempt = new AbortController();
    const stop = () => attempt.abort(new ProviderError('client left'));
    signal.addEventListener('abort', stop, { once: true });
    let timer = setTimeout(() => attempt.abort(new ProviderError('no first words in time')), wait);
    const aborted = new Promise((_, reject) => {
      attempt.signal.addEventListener('abort', () => reject(attempt.signal.reason), { once: true });
    });
    aborted.catch(() => {});

    const started = Date.now();
    let text = '';
    let iterator;
    try {
      iterator = provider.stream({ ...prompt, signal: attempt.signal })[Symbol.asyncIterator]();
      for (;;) {
        const { value, done } = await Promise.race([iterator.next(), aborted]);
        if (done) break;
        if (!value) continue;
        if (!text) log(`${provider.id} first words ${Date.now() - started}ms`);
        clearTimeout(timer);
        timer = setTimeout(() => attempt.abort(new ProviderError('stalled')), stallMs);
        text += value;
        send('chunk', { text: value });
      }
      if (!usable(text)) throw new ProviderError('no usable answer');

      log(`${provider.id} done ${Date.now() - started}ms`);
      send('done', { provider: provider.name, model: provider.model, fallback: failed.length > 0, failed });
      return;
    } catch (error) {
      if (signal.aborted) return;
      const reason = describe(attempt.signal.aborted ? attempt.signal.reason : error);
      // The stream broke (often a mid-answer 503). If what already arrived is a usable answer and
      // there is no ready model left to try, keep it rather than failing with a blank screen.
      if (usable(text) && !backup) {
        log(`${provider.id} ended early after ${Date.now() - started}ms (${reason}); keeping the partial answer`);
        send('done', { provider: provider.name, model: provider.model, fallback: failed.length > 0, failed });
        return;
      }
      log(`${provider.id} failed after ${Date.now() - started}ms: ${reason}`);
      failed.push(provider.name);
      // Throw away anything half written before the next model starts.
      if (text) send('reset', {});
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (!attempt.signal.aborted) attempt.abort(new ProviderError('finished'));
      iterator?.return?.().catch(() => {});
    }
  }

  send('failed', { message: 'No model answered', failed });
}

// Only fixed strings, status codes and error class names reach the log.
function describe(error) {
  if (error instanceof ProviderError) return error.message;
  if (error?.status) return `http ${error.status}`;
  return error?.cause?.code || error?.constructor?.name || 'error';
}
