// Recognizer for the desktop app: streams the chosen audio source (the microphone, or the
// computer's own sound) to the speech engine on this computer.
// Same interface as recognizer.js, plus:
//   onFinal(fn)  fn(text, { startedAt, endedAt }); may arrive just after stop()
//   busy()       true while words have been heard but not yet finished
//   flush()      ends the current phrase now; resolves when its text has arrived
//   pause()      stops taking words down but leaves the stream open, so start() is instant
//   setSource('mic'|'system')  switch capture source; reopens the stream if listening
//   prepare()    opens the microphone ahead of the meeting, discarding its audio, so start() is instant

const SAMPLE_RATE = 16000;
const MAX_QUEUED = 300; // blocks of a tenth of a second: older audio is dropped if the engine stalls

function toPcm(blocks) {
  const out = new Int16Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const block of blocks) {
    for (const sample of block) out[at++] = Math.max(-1, Math.min(1, sample)) * 0x7fff;
  }
  return out;
}

async function send(session, blocks, finish) {
  const res = await fetch(`/api/speech?session=${session}${finish ? '&finish=1' : ''}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: toPcm(blocks)
  });
  if (!res.ok) throw new Error('speech engine failed');
  return res.json();
}

const MIC_AUDIO = { echoCancellation: false, noiseSuppression: true, autoGainControl: true };

// Fails a hanging promise after `ms`, so a stuck capture request never leaves the panel on "Starting".
function withTimeout(promise, ms, message) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// Opens an audio stream for the chosen source.
//   'mic'    the room microphone (getUserMedia)
//   'system' the computer's own sound, so the client is heard even through headphones.
//            Electron grants loopback audio with no picker window (see desktop/main.js).
// Echo cancelling is off either way, so a client heard through the speakers is not removed.
async function openStream(source) {
  if (source === 'system') {
    // Chromium needs video requested to match the loopback grant; the video track is dropped at once.
    // The timeout guards against getDisplayMedia hanging when the grant cannot be made.
    const stream = await withTimeout(
      navigator.mediaDevices.getDisplayMedia({ audio: true, video: true }),
      8000,
      'system audio not granted'
    );
    stream.getVideoTracks().forEach((track) => track.stop());
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((track) => track.stop());
      throw new Error('no system audio');
    }
    return stream;
  }
  return navigator.mediaDevices.getUserMedia({ audio: MIC_AUDIO });
}

export function createLocalRecognizer({ source = 'mic' } = {}) {
  const handlers = { partial: () => {}, final: () => {}, state: () => {}, fallback: () => {} };
  let wanted = false;
  let captureSource = source;
  let audio = null; // { stream, context }
  let opening = 0;
  let pending = false; // a stream is being opened
  let turn = newTurn();
  let delivery = Promise.resolve(); // keeps requests in the order the audio was recorded
  let sending = false;
  let state = 'off';

  // One unbroken stretch of listening.
  function newTurn() {
    return { id: crypto.randomUUID(), queue: [], partial: '', startedAt: null, changedAt: 0, discarded: false };
  }

  const setState = (next) => {
    state = next;
    handlers.state(next);
  };

  function deliver(from, result) {
    if (from.discarded) return;
    if (wanted && state !== 'listening') setState('listening');
    for (const text of result.finals) {
      const startedAt = from.startedAt ?? Date.now();
      const endedAt = from.changedAt || Date.now();
      from.startedAt = null;
      from.partial = '';
      handlers.final(text, { startedAt, endedAt });
    }
    if (result.partial !== from.partial) {
      from.partial = result.partial;
      from.changedAt = Date.now();
      if (result.partial) from.startedAt ??= Date.now();
    }
    if (from === turn) handlers.partial(from.partial);
  }

  async function request(from, blocks, finish) {
    try {
      deliver(from, await send(from.id, blocks, finish));
    } catch {
      if (wanted && from === turn) setState('trouble');
    }
  }

  // One request at a time; audio recorded meanwhile goes in the next one.
  function pump() {
    if (sending || !turn.queue.length) return;
    sending = true;
    const from = turn;
    delivery = delivery.then(() => request(from, from.queue.splice(0), false)).then(() => {
      sending = false;
      pump();
    });
  }

  // Closes the current stretch and collects whatever text is still inside the engine.
  function finishTurn() {
    const from = turn;
    turn = newTurn();
    delivery = delivery.then(() => request(from, from.queue.splice(0), true));
    return delivery;
  }

  function release() {
    opening++;
    pending = false;
    audio?.stream.getTracks().forEach((track) => track.stop());
    audio?.context.close().catch(() => {});
    audio = null;
  }

  async function open() {
    release();
    const mine = opening;
    pending = true;
    if (wanted) setState('reconnecting');
    let stream;
    let context;
    try {
      stream = await openStream(captureSource);
      context = new AudioContext({ sampleRate: SAMPLE_RATE });
      await context.audioWorklet.addModule('speech/capture-worklet.js');
      if (mine !== opening) throw new Error('closed while opening');
      const node = new AudioWorkletNode(context, 'capture', { numberOfOutputs: 0 });
      // A system stream that grants but carries no real sound (common when loopback is unsupported)
      // would be silent forever. Watch the first couple of seconds; if nothing is audible, fall back.
      let heardSound = captureSource !== 'system';
      if (!heardSound) {
        setTimeout(() => {
          if (mine === opening && wanted && !heardSound) fallBackToMic();
        }, 2500);
      }
      node.port.onmessage = (event) => {
        if (mine !== opening || !wanted) return; // paused: the audio is thrown away here
        if (!heardSound) { for (const s of event.data) if (Math.abs(s) > 0.003) { heardSound = true; break; } }
        turn.queue.push(event.data);
        if (turn.queue.length > MAX_QUEUED) turn.queue.shift();
        pump();
      };
      context.createMediaStreamSource(stream).connect(node);
      audio = { stream, context };
      pending = false;
      stream.getAudioTracks()[0].onended = () => {
        if (mine !== opening) return;
        if (wanted) setState('paused');
        else release(); // lost while waiting: start() opens a new one
      };
      setState(wanted ? 'listening' : 'off');
    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      context?.close().catch(() => {});
      if (mine !== opening) return;
      pending = false;
      if (!wanted) return; // preparing failed: start() tries again and reports it
      // System audio could not even be opened: fall back to the microphone, or report trouble.
      if (captureSource === 'system') return fallBackToMic();
      setState('blocked');
    }
  }

  // Switch this session to the microphone when system audio cannot be used, and say so.
  function fallBackToMic() {
    captureSource = 'mic';
    handlers.fallback('mic');
    open();
  }

  return {
    start() {
      wanted = true;
      if (audio) setState('listening');
      else if (pending) setState('reconnecting'); // already on its way
      else open();
    },
    // Microphone only: system audio has to be checked for sound while a meeting is running.
    prepare() {
      if (!audio && !pending && captureSource === 'mic') open();
    },
    pause() {
      wanted = false;
      finishTurn(); // keep what was said up to now
      handlers.partial('');
      setState('off');
    },
    stop({ discard = false } = {}) {
      wanted = false;
      release();
      if (discard) {
        turn.discarded = true;
        turn = newTurn();
      } else {
        finishTurn(); // keep what was said up to now
      }
      handlers.partial('');
      setState('off');
    },
    resume() {
      if (wanted && (state === 'paused' || state === 'blocked')) open();
    },
    // Switch between 'mic' and 'system'. Reopens the stream if currently listening.
    setSource(next) {
      if (next === captureSource) return;
      captureSource = next;
      if (wanted) open();
      else release();
    },
    source: () => captureSource,
    busy: () => Boolean(turn.partial),
    flush: () => finishTurn().then(() => handlers.partial(turn.partial)),
    onPartial(fn) { handlers.partial = fn; },
    onFinal(fn) { handlers.final = fn; },
    onState(fn) { handlers.state = fn; },
    onFallback(fn) { handlers.fallback = fn; }
  };
}
