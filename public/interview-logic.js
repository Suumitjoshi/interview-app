// Pure helpers for the mock interview: reading the model's reply lines.

// The interviewer's question: the first "- " line, without quotes.
export function parseQuestion(text) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /^[-*•]\s+\S/.test(l)) ?? lines.join(' ');
  return line.replace(/^[-*•]\s+/, '').replace(/^["“](.*)["”]$/, '$1').trim();
}

// A marked answer or the debrief: SCORE plus "- Lead: text" lines.
export function parseReport(text) {
  const score = String(text).match(/^\s*SCORE:\s*(\d+(?:\.\d+)?)/mi);
  const items = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const m = raw.trim().match(/^(?:[-*•]\s+)?([A-Za-z][A-Za-z -]{1,30}):\s*(.+)$/);
    if (m && !/^score$/i.test(m[1])) items.push({ lead: m[1].trim(), text: m[2].replace(/\*\*/g, '').trim() });
  }
  return { score: score ? Math.min(10, Math.max(0, Math.round(Number(score[1])))) : null, items };
}

// The average of the scores that exist, or null.
export function averageScore(turns) {
  const scores = turns.map((t) => t.score).filter((s) => Number.isFinite(s));
  return scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null;
}

// Plain text of the whole practice session, for copying.
export function reportText({ role, turns, summary }) {
  const out = [`Mock interview${role ? `: ${role}` : ''}`, ''];
  turns.forEach((t, i) => {
    out.push(`Q${i + 1}. ${t.q}`, `Your answer: ${t.a || '(skipped)'}`);
    if (t.score !== null) out.push(`Score: ${t.score}/10`);
    if (t.star) out.push(`STAR: ${['s', 't', 'a', 'r'].map((k) => `${k.toUpperCase()}=${t.star[k]}`).join(' ')}${t.starTip ? ` (${t.starTip})` : ''}`);
    if (t.coach) out.push(`Delivery: ${t.coach.words} words${t.coach.wpm ? `, ${t.coach.wpm} words/min` : ''}, ${t.coach.fillerTotal} fillers. ${t.coach.notes.join(' ')}`);
    for (const item of t.items || []) out.push(`${item.lead}: ${item.text}`);
    out.push('');
  });
  if (summary) {
    out.push(`Overall${summary.score === null ? '' : `: ${summary.score}/10`}`);
    for (const item of summary.items) out.push(`${item.lead}: ${item.text}`);
  }
  return out.join('\n').trim();
}

// Takes the "Follow-up" line out of a marked answer. "none" means the answer needed no follow-up.
export function splitFollowUp(items) {
  const found = items.find((i) => /^follow-?up$/i.test(i.lead));
  const text = found && !/^none(?![a-z])/i.test(found.text) ? found.text : '';
  return { items: items.filter((i) => i !== found), followUp: text };
}

// The gaps worth probing, for the question prompt.
export function gapFocus(items) {
  return items.filter((i) => /missing|thin/i.test(i.lead)).map((i) => i.text).join(' | ').slice(0, 1500);
}

// ---- Spoken-answer coaching: worked out on this computer from the words and the speaking time ----

const FILLER = /\b(um+|uh+|erm?|you know|i mean|kind of|sort of|basically|literally|actually)\b/gi;
const IDEAL_WPM = [110, 170];
const IDEAL_WORDS = [40, 260]; // under about 15 seconds is thin, over about 1 min 45 is rambling

export function coachStats({ text, speakingMs = 0 }) {
  const clean = String(text).trim();
  const words = clean ? clean.split(/\s+/).length : 0;
  const counts = new Map();
  for (const [word] of clean.matchAll(FILLER)) {
    const key = word.toLowerCase().replace(/^(u[hm])\1*$/, '$1').replace(/^um+$/, 'um').replace(/^uh+$/, 'uh');
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const fillers = [...counts].sort((a, b) => b[1] - a[1]);
  const fillerTotal = fillers.reduce((n, [, c]) => n + c, 0);
  const rate = words ? (fillerTotal / words) * 100 : 0;
  const wpm = speakingMs >= 3000 && words >= 10 ? Math.round(words / (speakingMs / 60000)) : null;
  const pace = wpm === null ? null : wpm < IDEAL_WPM[0] ? 'slow' : wpm > IDEAL_WPM[1] ? 'fast' : 'good';
  const length = words < IDEAL_WORDS[0] ? 'short' : words > IDEAL_WORDS[1] ? 'long' : 'good';
  const fillerLevel = rate >= 4 ? 'high' : rate >= 2 ? 'some' : 'low';
  const seconds = Math.round((speakingMs >= 3000 ? speakingMs : (words / 150) * 60000) / 1000);

  const notes = [];
  if (pace === 'fast') notes.push('You spoke quickly. Slow down and pause between points so the listener can follow.');
  if (pace === 'slow') notes.push('Your pace was slow. Aim for a steady conversational pace and cut the long gaps.');
  if (length === 'short') notes.push('That was brief. Add an example or a result to give the answer substance.');
  if (length === 'long') notes.push('That ran long. Lead with the answer, then give one example, and stop.');
  if (fillerLevel !== 'low') notes.push(`Filler words came up ${fillerTotal} times. Replace them with a short silent pause.`);
  if (!notes.length) notes.push('Good delivery: steady pace, a sensible length and few fillers.');
  return { words, wpm, pace, seconds, length, fillers, fillerTotal, fillerLevel, notes };
}

// ---- STAR check: the marking step reports "STAR: S=yes T=partial A=yes R=no" for behavioural questions ----

export function splitStar(items) {
  const line = items.find((i) => /^star$/i.test(i.lead));
  const tip = items.find((i) => /^star tip$/i.test(i.lead));
  const rest = items.filter((i) => i !== line && i !== tip);
  if (!line || /^n\/?a\b/i.test(line.text)) return { items: rest, star: null, tip: '' };
  const star = {};
  for (const key of ['s', 't', 'a', 'r']) {
    const m = line.text.match(new RegExp('(?:^|[ ,;])' + key + '[ ]*=[ ]*(yes|partial|no)', 'i'));
    star[key] = m ? m[1].toLowerCase() : 'no';
  }
  return { items: rest, star, tip: tip && !/^none\b/i.test(tip.text) ? tip.text : '' };
}

// ---- Practice history: sessions are kept oldest to newest, newest last ----

export function addSession(history, session, max = 30) {
  return [...history.filter((s) => s.id !== session.id), session].sort((a, b) => a.at - b.at).slice(-max);
}

const num = (v) => (Number.isFinite(v) ? v : null);

export function trend(history) {
  const scores = history.map((s) => num(s.score)).filter((s) => s !== null);
  const last = history.at(-1);
  const before = history.at(-2);
  const delta = num(last?.score) !== null && num(before?.score) !== null ? last.score - before.score : null;
  return {
    count: history.length,
    latest: num(last?.score),
    previous: num(before?.score),
    delta,
    best: scores.length ? Math.max(...scores) : null,
    average: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null
  };
}

export function compareText(t) {
  if (t.delta === null) return '';
  if (t.delta === 0) return `Same as your last session (${t.previous}/10).`;
  return `${t.delta > 0 ? 'Up' : 'Down'} ${Math.abs(t.delta)} from your last session (${t.previous}/10).`;
}

// ---- Preparation lists (question bank, questions to ask) ----

// Groups "Question" lines with the lines that follow them. Lines before the first Question are dropped.
export function parseGroups(items) {
  const groups = [];
  for (const item of items) {
    if (/^question$/i.test(item.lead)) groups.push({ question: item.text, fields: [] });
    else if (groups.length) groups.at(-1).fields.push(item);
  }
  return groups;
}

export function prepText(title, groups) {
  const out = [title, ''];
  groups.forEach((g, i) => {
    out.push(`${i + 1}. ${g.question}`);
    for (const f of g.fields) out.push(`   ${f.lead}: ${f.text}`);
    out.push('');
  });
  return out.join('\n').trim();
}
