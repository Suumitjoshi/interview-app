// Where the local speech model lives.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODEL_NAME = 'sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06';
export const MODEL_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${MODEL_NAME}.tar.bz2`;
export const MODELS_DIR = fileURLToPath(new URL('../../models', import.meta.url));
export const MODEL_FILES = ['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt'];

export const modelDir = (env = process.env) => env.SPEECH_MODEL_DIR || path.join(MODELS_DIR, MODEL_NAME);
export const hasModel = (dir = modelDir()) => MODEL_FILES.every((file) => existsSync(path.join(dir, file)));
