/*
 * Recognizer interface. Any speech service can replace the browser one by returning:
 *
 *   start()          begin listening (must keep itself running until stop())
 *   stop()           stop listening
 *   resume()         retry after a 'paused' state; call from a click or key press
 *   onPartial(fn)    fn(text)  words heard so far in the current phrase
 *   onFinal(fn)      fn(text)  a finished phrase
 *   onState(fn)      fn(state) 'off' | 'listening' | 'reconnecting' | 'paused' | 'blocked'
 */
const RESTART_MS = 150;

export function createWebSpeechRecognizer({ lang = navigator.language || 'en-US' } = {}) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) return null;

  const handlers = { partial: () => {}, final: () => {}, state: () => {} };
  let wanted = false;
  let active = null;
  let timer = null;
  let quickFailures = 0;
  let everStarted = false;
  let state = 'off';

  const setState = (next) => {
    state = next;
    handlers.state(next);
  };

  function open() {
    clearTimeout(timer);
    if (!wanted || active) return;
    const rec = new Recognition();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = lang;
    const openedAt = Date.now();
    let error = '';

    rec.onstart = () => {
      everStarted = true;
      setState('listening');
    };
    rec.onresult = (event) => {
      if (active !== rec) return; // late words from a session that was closed
      quickFailures = 0;
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) handlers.final(result[0].transcript.trim());
        else interim += result[0].transcript;
      }
      handlers.partial(interim.trim());
    };
    rec.onerror = (event) => {
      error = event.error;
    };
    rec.onend = () => {
      if (active !== rec) return;
      active = null;
      handlers.partial('');
      if (!wanted) return setState('off');

      if (error === 'not-allowed' || error === 'service-not-allowed' || error === 'audio-capture') {
        return setState(everStarted ? 'paused' : 'blocked');
      }
      // Silence ends a session normally; repeated instant failures mean something is wrong.
      quickFailures = Date.now() - openedAt < 1000 && error !== 'no-speech' ? quickFailures + 1 : 0;
      if (quickFailures >= 5) return setState('paused');
      setState('reconnecting');
      timer = setTimeout(open, RESTART_MS);
    };

    active = rec;
    try {
      rec.start();
    } catch {
      active = null;
      setState('paused');
    }
  }

  return {
    start() {
      wanted = true;
      quickFailures = 0;
      open();
    },
    stop() {
      wanted = false;
      clearTimeout(timer);
      if (active) {
        const rec = active;
        active = null;
        rec.abort();
      }
      handlers.partial('');
      setState('off');
    },
    resume() {
      if (!wanted || (state !== 'paused' && state !== 'blocked')) return;
      quickFailures = 0;
      open();
    },
    onPartial(fn) { handlers.partial = fn; },
    onFinal(fn) { handlers.final = fn; },
    onState(fn) { handlers.state = fn; }
  };
}
