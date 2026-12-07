// Reads the post-meeting summary reply: "- Lead: text" lines, then an EMAIL: block.

const LINE = /^(?:[-*•]\s+)?([A-Za-z][A-Za-z -]{1,24}):\s*(.+)$/;
const none = (text) => /^none\b/i.test(text.trim());

export function parseSummary(raw) {
  const text = String(raw).replace(/\*\*/g, '');
  const at = text.search(/^\s*EMAIL:\s*$/im);
  const head = at >= 0 ? text.slice(0, at) : text;
  const mail = at >= 0 ? text.slice(at).replace(/^\s*EMAIL:\s*/i, '') : '';

  const out = { summary: [], decisions: [], actions: [], followUps: [], subject: '', body: '' };
  for (const row of head.split(/\r?\n/)) {
    const m = row.trim().match(LINE);
    if (!m) continue;
    const lead = m[1].trim().toLowerCase();
    const value = m[2].trim();
    if (lead === 'summary') out.summary.push(value);
    else if (lead === 'decision' && !none(value)) out.decisions.push(value);
    else if (lead === 'follow-up' || lead === 'followup') out.followUps.push(value);
    else if (lead === 'action') {
      const [what, who = '', when = ''] = value.split('|').map((part) => part.trim());
      out.actions.push({ what, who: /^unknown$/i.test(who) ? '' : who, when: /^not stated$/i.test(when) ? '' : when });
    }
  }
  const lines = mail.trim().split(/\r?\n/);
  const first = lines[0]?.match(/^subject:\s*(.*)$/i);
  if (first) {
    out.subject = first[1].trim();
    lines.shift();
  }
  out.body = lines.join('\n').trim();
  return out;
}

export function hasContent(s) {
  return Boolean(s.summary.length || s.actions.length || s.followUps.length || s.decisions.length || s.body);
}

export function actionText(a) {
  const extra = [a.who && `who: ${a.who}`, a.when && `when: ${a.when}`].filter(Boolean).join(', ');
  return extra ? `${a.what} (${extra})` : a.what;
}

// The summary part as plain text, for copying.
export function summaryText(s, title = '') {
  const out = [title || 'Meeting summary', ''];
  if (s.summary.length) out.push('SUMMARY', ...s.summary.map((t) => `- ${t}`), '');
  if (s.decisions.length) out.push('DECISIONS', ...s.decisions.map((t) => `- ${t}`), '');
  if (s.actions.length) out.push('ACTION ITEMS', ...s.actions.map((a) => `- [ ] ${actionText(a)}`), '');
  if (s.followUps.length) out.push('FOLLOW-UPS', ...s.followUps.map((t) => `- ${t}`), '');
  return out.join('\n').trim();
}

export function emailText(s) {
  return `${s.subject ? `Subject: ${s.subject}\n\n` : ''}${s.body}`.trim();
}
