// npm run get-model — downloads the speech model used by the desktop app (about 57 MB).
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { hasModel, modelDir, MODEL_URL, MODELS_DIR } from '../server/speech/model.js';
import path from 'node:path';

if (hasModel()) {
  console.log(`Speech model already present in ${modelDir()}`);
} else {
  mkdirSync(MODELS_DIR, { recursive: true });
  console.log('Downloading the speech model…');
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`download failed: http ${res.status}`);
  const archive = path.join(MODELS_DIR, 'model.tar.bz2');
  writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
  execFileSync('tar', ['-xjf', 'model.tar.bz2'], { cwd: MODELS_DIR, stdio: 'inherit' });
  rmSync(archive);
  console.log(`Ready in ${modelDir()}`);
}
