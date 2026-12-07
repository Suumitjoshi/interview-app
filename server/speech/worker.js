// Runs the speech model on its own thread, so listening never holds up the screen or the answers.
import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

const SAMPLE_RATE = 16000;
const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
const file = (name) => path.join(workerData.dir, name);

const recognizer = new sherpa.OnlineRecognizer({
  featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
  modelConfig: {
    transducer: { encoder: file('encoder.onnx'), decoder: file('decoder.onnx'), joiner: file('joiner.onnx') },
    tokens: file('tokens.txt'),
    numThreads: workerData.threads,
    provider: 'cpu'
  },
  // A phrase ends after this much quiet, or at 20 seconds. The page joins phrases split by pauses.
  enableEndpoint: true,
  rule1MinTrailingSilence: 2.4,
  rule2MinTrailingSilence: 0.8,
  rule3MinUtteranceLength: 20
});

let current = null; // { id, stream }; there is one microphone, so one stream

function decode(stream) {
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  return recognizer.getResult(stream).text.trim();
}

function hear({ session, samples, finish }) {
  if (current?.id !== session) current = { id: session, stream: recognizer.createStream() };
  const { stream } = current;
  const finals = [];
  let partial = '';
  // Fed a tenth of a second at a time so that pauses inside a large block are still noticed.
  for (let at = 0; at < samples.length; at += 1600) {
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: samples.subarray(at, at + 1600) });
    partial = decode(stream);
    if (recognizer.isEndpoint(stream)) {
      if (partial) finals.push(partial);
      partial = '';
      recognizer.reset(stream);
    }
  }
  if (finish) {
    // A little silence pushes the last word through.
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: new Float32Array(SAMPLE_RATE * 0.8) });
    stream.inputFinished();
    const last = decode(stream);
    if (last) finals.push(last);
    partial = '';
    current = null;
  }
  return { partial, finals };
}

parentPort.on('message', ({ id, ...request }) => {
  try {
    parentPort.postMessage({ id, result: hear(request) });
  } catch (error) {
    current = null;
    parentPort.postMessage({ id, error: error.constructor.name });
  }
});

// The first run of the model is slow, so it is done before anyone speaks.
hear({ session: 'warm-up', samples: new Float32Array(SAMPLE_RATE), finish: true });

parentPort.postMessage({ ready: true });
