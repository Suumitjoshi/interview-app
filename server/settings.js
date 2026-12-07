// Model keys and model names that can be changed from the Settings tab.
// Keys are kept on the server (saved to the .env file) and are never sent back to the page:
// the page only learns whether one is set and its last four characters.
import fs from 'node:fs';

// What a fresh install uses. "Reset models" returns to these.
export const DEFAULTS = {
  googleModel: 'gemini-3.5-flash',
  googleBackup: 'gemini-3.6-flash,gemini-3.5-flash-lite',
  googleThinking: 'minimal',
  anthropicModel: 'claude-haiku-5-5',
  anthropicFast: true
};

const KEY = /^[A-Za-z0-9_.-]{10,300}$/;
const MODEL = /^[A-Za-z0-9._:/-]{1,100}$/;
const THINKING = ['', 'minimal', 'low', 'medium', 'high'];

const hint = (key) => (key ? { set: true, hint: key.slice(-4) } : { set: false, hint: '' });

// What the page may see: never a full key.
export function publicSettings(config) {
  return {
    googleKey: hint(config.google.apiKey),
    googleModel: config.google.model,
    googleBackup: config.google.backupModel || '',
    googleThinking: config.google.thinkingLevel || '',
    anthropicKey: hint(config.anthropic.apiKey),
    anthropicModel: config.anthropic.model,
    anthropicFast: Boolean(config.anthropic.fastFields),
    defaults: DEFAULTS
  };
}

// Checks a request from the page. Returns { error } or { changes, env }:
// changes are applied to the running config, env are the lines written to the .env file.
// Everything written to the file is checked here, so a value can never add a line to it.
export function readSettingsUpdate(body) {
  if (!body || typeof body !== 'object') return { error: 'nothing to save' };
  const changes = {};
  const env = {};
  const bad = (what) => ({ error: `${what} is not valid` });

  const setKey = (field, clearField, envName, section) => {
    if (body[clearField] === true) {
      changes[section] = { ...changes[section], apiKey: '' };
      env[envName] = '';
    } else if (body[field] !== undefined && body[field] !== '') {
      const value = typeof body[field] === 'string' ? body[field].trim() : '';
      if (!KEY.test(value)) return bad('That key');
      changes[section] = { ...changes[section], apiKey: value };
      env[envName] = value;
    }
    return null;
  };
  const setModel = (field, envName, section, prop) => {
    if (body[field] === undefined) return null;
    const value = typeof body[field] === 'string' ? body[field].trim() : '';
    if (!MODEL.test(value)) return bad('That model name');
    changes[section] = { ...changes[section], [prop]: value };
    env[envName] = value;
    return null;
  };

  const failed = setKey('googleKey', 'clearGoogleKey', 'GOOGLE_API_KEY', 'google')
    || setKey('anthropicKey', 'clearAnthropicKey', 'ANTHROPIC_API_KEY', 'anthropic')
    || setModel('googleModel', 'GOOGLE_MODEL', 'google', 'model')
    || setModel('anthropicModel', 'ANTHROPIC_MODEL', 'anthropic', 'model');
  if (failed) return failed;

  if (body.googleBackup !== undefined) {
    const parts = String(body.googleBackup).split(',').map((m) => m.trim()).filter(Boolean);
    if (!parts.every((m) => MODEL.test(m)) || parts.length > 5) return bad('The backup model list');
    changes.google = { ...changes.google, backupModel: parts.join(',') };
    env.GOOGLE_BACKUP_MODEL = parts.join(',');
  }
  if (body.googleThinking !== undefined) {
    if (!THINKING.includes(body.googleThinking)) return bad('That thinking level');
    changes.google = { ...changes.google, thinkingLevel: body.googleThinking };
    env.GOOGLE_THINKING_LEVEL = body.googleThinking;
  }
  if (body.anthropicFast !== undefined) {
    changes.anthropic = { ...changes.anthropic, fastFields: body.anthropicFast === true };
    env.ANTHROPIC_FAST_MODE_FIELDS = body.anthropicFast === true ? '1' : '0';
  }
  if (body.resetModels === true) {
    changes.google = { ...changes.google, model: DEFAULTS.googleModel, backupModel: DEFAULTS.googleBackup, thinkingLevel: DEFAULTS.googleThinking };
    changes.anthropic = { ...changes.anthropic, model: DEFAULTS.anthropicModel, fastFields: DEFAULTS.anthropicFast };
    Object.assign(env, {
      GOOGLE_MODEL: DEFAULTS.googleModel, GOOGLE_BACKUP_MODEL: DEFAULTS.googleBackup, GOOGLE_THINKING_LEVEL: DEFAULTS.googleThinking,
      ANTHROPIC_MODEL: DEFAULTS.anthropicModel, ANTHROPIC_FAST_MODE_FIELDS: DEFAULTS.anthropicFast ? '1' : '0'
    });
  }
  if (!Object.keys(env).length) return { error: 'nothing to save' };
  return { changes, env };
}

export function applySettings(config, changes) {
  Object.assign(config.google, changes.google);
  Object.assign(config.anthropic, changes.anthropic);
}

// Sets NAME=value lines in an .env file, leaving every other line as it is.
export function writeEnvFile(file, values) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text ? text.split(/\r?\n/) : [];
  if (lines.length && lines.at(-1) === '') lines.pop();
  for (const [name, value] of Object.entries(values)) {
    const at = lines.findIndex((line) => line.trimStart().startsWith(`${name}=`));
    if (at >= 0) lines[at] = `${name}=${value}`;
    else lines.push(`${name}=${value}`);
  }
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, lines.join(eol) + eol);
  fs.renameSync(temp, file);
}

// Only the computer's own page may change settings: a web page opened in another tab must not.
export function localOnly(req, res, next) {
  const host = req.headers.host || '';
  const origin = req.headers.origin;
  const ok = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) && (!origin || origin === `http://${host}`);
  if (!ok) return res.status(403).json({ error: 'not allowed' });
  next();
}
