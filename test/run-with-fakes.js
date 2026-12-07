// npm run fake — runs the panel against local stand-ins, for trying the screen without keys.
// Optional: FAKE_GOOGLE=error|slow|cut|junk  FAKE_CLAUDE=error|slow|cut|junk
import { startFakes } from './fake-providers.js';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/app.js';

const fakes = await startFakes({ google: process.env.FAKE_GOOGLE || 'ok', claude: process.env.FAKE_CLAUDE || 'ok' });
const config = loadConfig({ ...fakes.env, PORT: process.env.PORT });
createApp(config, { log: console.log }).listen(config.port, config.host, () => {
  console.log(`STAND-IN MODELS (no real answers) on http://localhost:${config.port}`, fakes.modes);
});
