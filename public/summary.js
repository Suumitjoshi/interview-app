// After the meeting: a summary, action items, follow-ups and a draft email, written from the
// questions the client raised. Everything is built with textContent, never as markup.
import { requestAnswer } from './answer-stream.js';
import { parseSummary, hasContent, actionText, summaryText, emailText } from './summary-logic.js';

const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== false && c !== ''));
  return node;
}

export function initSummary({ entries, title, role, settings }) {
  let job = null;
  let latest = null;

  const status = (text) => { $('sumStatus').textContent = text; };
  const list = (target, items, build) => {
    target.replaceChildren(...items.map(build));
    target.parentElement.hidden = !items.length;
  };

  function render(s) {
    latest = s;
    list($('sumSummary'), s.summary, (t) => el('li', {}, t));
    list($('sumDecisions'), s.decisions, (t) => el('li', {}, t));
    list($('sumActions'), s.actions, (a) => el('li', {}, el('label', {}, el('input', { type: 'checkbox' }), ' ', actionText(a))));
    list($('sumFollow'), s.followUps, (t) => el('li', {}, t));
    $('sumMail').hidden = !(s.subject || s.body);
    $('sumSubject').value = s.subject;
    $('sumBody').value = s.body;
  }

  $('sumGo').addEventListener('click', async () => {
    const items = entries();
    $('sumError').hidden = true;
    if (!items.length) {
      status('Nothing to summarise yet: no questions were answered in this meeting.');
      return;
    }
    job?.abort();
    job = new AbortController();
    const mine = job;
    $('sumGo').disabled = true;
    $('sumOut').hidden = false;
    render({ summary: [], decisions: [], actions: [], followUps: [], subject: '', body: '' });
    status('Writing…');
    let raw = '';
    let failed = false;
    try {
      await requestAnswer({
        entries: items, title: title(), role: role(), to: $('sumTo').value, tone: $('sumTone').value,
        primary: settings.primary, fallback: settings.fallback, timeout: Math.max(4, Number(settings.timeout) || 4)
      }, (event, data) => {
        if (mine.signal.aborted) return;
        if (event === 'reset') raw = '';
        else if (event === 'chunk') { raw += data.text; render(parseSummary(raw)); }
        else if (event === 'failed') failed = true;
      }, mine.signal, '/api/summary');
      if (failed || !hasContent(parseSummary(raw))) throw new Error('no answer');
      status('Done. Check the names, dates and anything in [brackets] before you send it.');
    } catch {
      if (mine.signal.aborted) return;
      $('sumOut').hidden = true;
      status('');
      $('sumError').replaceChildren(el('span', {}, 'The summary could not be written. Check the connection and keys in Settings.'),
        el('button', { type: 'button', className: 'small', onclick: () => $('sumGo').click() }, 'Try again'));
      $('sumError').hidden = false;
    } finally {
      if (!mine.signal.aborted) $('sumGo').disabled = false;
    }
  });

  async function copy(button, text, label) {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch { button.textContent = 'Copy blocked'; }
    setTimeout(() => { button.textContent = label; }, 1500);
  }
  $('sumCopySummary').addEventListener('click', () => latest && copy($('sumCopySummary'), summaryText(latest, title()), 'Copy summary'));
  // The email is copied from the boxes, so edits made there are included.
  $('sumCopyMail').addEventListener('click', () => copy($('sumCopyMail'), emailText({ subject: $('sumSubject').value, body: $('sumBody').value }), 'Copy email'));

  // A cleared meeting has nothing to summarise: hide the old result.
  return {
    reset() {
      job?.abort();
      $('sumOut').hidden = true;
      $('sumError').hidden = true;
      $('sumGo').disabled = false;
      status('');
      latest = null;
    }
  };
}
