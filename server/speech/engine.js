// Speech to text on this computer. The worker is started on first use and kept.
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { hasModel, modelDir } from './model.js';

export function createSpeechEngine({ dir = modelDir(), log = () => {} } = {}) {
  let starting = null;
  let worker = null;
  let nextId = 0;
  const waiting = new Map();

  function drop(reason) {
    log(`speech engine stopped: ${reason}`);
    for (const { reject } of waiting.values()) reject(new Error(reason));
    waiting.clear();
    worker = null;
    starting = null;
  }

  function start() {
    if (starting) return starting;
    if (!hasModel(dir)) return Promise.reject(new Error('speech model missing'));
    const began = Date.now();
    starting = new Promise((resolve, reject) => {
      const next = new Worker(new URL('./worker.js', import.meta.url), {
        workerData: { dir, threads: Math.min(2, Math.max(1, availableParallelism() - 2)) }
      });
      next.on('message', (message) => {
        if (message.ready) {
          worker = next;
          log(`speech engine ready ${Date.now() - began}ms`);
          return resolve();
        }
        const call = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) call?.reject(new Error(message.error));
        else call?.resolve(message.result);
      });
      // Only the error class is logged: messages could hold anything.
      next.on('error', (error) => { reject(error); drop(error.constructor.name); });
      next.on('exit', (code) => { if (worker === next) drop(`exit ${code}`); });
    });
    starting.catch(() => { starting = null; });
    return starting;
  }

  return {
    warmUp: () => start().catch((error) => log(`speech engine unavailable: ${error.constructor.name}`)),
    ready: () => start(),
    // samples: Float32Array at 16 kHz. Returns { partial, finals }.
    async hear(session, samples, finish) {
      await start();
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        waiting.set(id, { resolve, reject });
        worker.postMessage({ id, session, samples, finish });
      });
    },
    async close() {
      const old = worker;
      worker = null;
      starting = null;
      await old?.terminate();
    }
  };
}
