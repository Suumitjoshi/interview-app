// The Model providers group in Settings. Keys and models live on the server (the .env file):
// this page sends a key once when it is saved and is only ever told whether one is set.
const $ = (id) => document.getElementById(id);

export function initKeys({ openSettings }) {
  const status = (text, tone = '') => {
    $('kStatus').textContent = text;
    $('kStatus').className = `hint ${tone}`.trim();
  };
  const notices = [...document.querySelectorAll('.keyNotice')];
  for (const button of document.querySelectorAll('[data-open-keys]')) button.addEventListener('click', openSettings);

  async function call(path, body) {
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `http ${res.status}`);
    return data;
  }

  function show(s) {
    $('kGoogleModel').value = s.googleModel;
    $('kGoogleBackup').value = s.googleBackup;
    $('kGoogleThinking').value = s.googleThinking;
    $('kAnthropicModel').value = s.anthropicModel;
    $('kAnthropicFast').checked = s.anthropicFast;
    for (const [name, key] of [['Google', s.googleKey], ['Anthropic', s.anthropicKey]]) {
      $(`k${name}State`).textContent = key.set ? `Saved, ending ${key.hint}.` : 'No key saved.';
      $(`k${name}Clear`).hidden = !key.set;
      $(`k${name}Key`).value = '';
    }
    const none = !s.googleKey.set && !s.anthropicKey.set;
    for (const notice of notices) notice.hidden = !none;
  }

  async function save(extra = {}, done = 'Saved. The change is in use now.') {
    status('Saving…');
    try {
      const body = {
        googleModel: $('kGoogleModel').value, googleBackup: $('kGoogleBackup').value, googleThinking: $('kGoogleThinking').value,
        anthropicModel: $('kAnthropicModel').value, anthropicFast: $('kAnthropicFast').checked, ...extra
      };
      if ($('kGoogleKey').value.trim()) body.googleKey = $('kGoogleKey').value;
      if ($('kAnthropicKey').value.trim()) body.anthropicKey = $('kAnthropicKey').value;
      show(await call('/api/config', body));
      status(done, 'ok');
    } catch (error) {
      status(`Not saved: ${error.message}`, 'bad');
    }
  }

  $('kSave').addEventListener('click', () => save());
  $('kReset').addEventListener('click', () => save({ resetModels: true }, 'Models set back to the defaults.'));
  $('kGoogleClear').addEventListener('click', () => save({ clearGoogleKey: true }, 'Google key removed.'));
  $('kAnthropicClear').addEventListener('click', () => save({ clearAnthropicKey: true }, 'Anthropic key removed.'));

  $('kTest').addEventListener('click', async () => {
    status('Testing…');
    $('kTest').disabled = true;
    try {
      const r = await call('/api/config/test', {});
      const line = (name, x) => (!x.ready ? `${name}: no key` : x.ok ? `${name}: working (${x.model})` : `${name}: failed (${x.reason}). Check the key and model name.`);
      const parts = [line('Google', r.google), line('Anthropic', r.claude)];
      status(parts.join('  ·  '), (r.google.ok || r.claude.ok) && !(r.google.ready && !r.google.ok) && !(r.claude.ready && !r.claude.ok) ? 'ok' : 'bad');
    } catch (error) {
      status(`Could not test: ${error.message}`, 'bad');
    } finally {
      $('kTest').disabled = false;
    }
  });

  call('/api/config').then(show).catch(() => status('Could not read the saved settings.', 'bad'));
}
