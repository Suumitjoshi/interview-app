import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createApp } from './app.js';

try {
  process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const config = loadConfig();
const log = (message) => console.log(`${new Date().toISOString()} ${message}`);

createApp(config, { log, envFile: fileURLToPath(new URL('../.env', import.meta.url)) }).listen(config.port, config.host, (error) => {
  if (error) throw error;
  console.log(`Meeting Reference Panel on http://localhost:${config.port}`);
  console.log(`Google key: ${config.google.apiKey ? 'set' : 'missing'} (${config.google.model})`);
  console.log(`Anthropic key: ${config.anthropic.apiKey ? 'set' : 'missing'} (${config.anthropic.model})`);
});
