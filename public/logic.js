// Pure rules with no page access, so they can be tested in Node.

const STARTERS = /^(?:(?:and|so|but|ok|okay|well|also|um|uh)[,\s]+)*(what|how|why|which|who|when|where|can|could|do|does|did|is|are|will|would|should)\b/;
const VIEWS = /(share your (views?|thoughts?|opinion)|your (views?|thoughts?|opinion)|what do you think|walk us through|please (share|explain)|can you explain|tell us (about|how)|let us know|any (suggestions?|ideas?|recommendations?)|recommend|advise|how much|how long)/;

export function isQuestion(text) {
  const s = text.trim().toLowerCase();
  return /\?$/.test(s) || STARTERS.test(s);
}

export function isViewRequest(text) {
  return VIEWS.test(text.toLowerCase());
}

// mode: 'views' | 'questions' | 'manual'
export function shouldAnswer(text, mode) {
  if (mode === 'manual') return false;
  if (isQuestion(text)) return true;
  return mode === 'views' && isViewRequest(text);
}

// The speech model tends to write ".NET Core" as ".net code", which is also a real phrase. It is
// corrected only where a product name is clearly meant: asking what it is, or setting it beside another .NET.
const NET_CODE = String.raw`(?:\.net|\bdot ?net|\bnet)\s+code(?=\s*(?:$|[?.!,]|(?:and|or|versus|vs)\b))`;
const ASKED_WHAT = new RegExp(String.raw`(\b(?:what is|what's|what do you mean by|what does|define|explain|tell me about|(?:\.net|net) (?:standard|framework) (?:and|or|versus|vs\.?))\s+)${NET_CODE}`, 'gi');
const COMPARED = new RegExp(String.raw`${NET_CODE}(?=\s*(?:and|or|versus|vs\.?)\s+(?:the\s+)?(?:\.net|dot ?net|net)\b)`, 'gi');

export const fixTerms = (text) => text.replace(ASKED_WHAT, '$1.NET Core').replace(COMPARED, '.NET Core');

// Who is talking is chosen by hand. Only the client is ever recorded.
export const SPEAKERS = ['Me', 'Client', 'Team member'];
export const CLIENT = 1;

// A pause does not end a turn: speech that resumes soon joins the last line, unless someone else
// was chosen in between. The length cap keeps a long turn within what the server accepts as one question.
export const MAX_TURN_CHARS = 1500;

export function continuesTurn(line, startedAt, pauseMs, text = '', closedAt = 0) {
  const otherSpokeBetween = line && line.endedAt <= closedAt && startedAt >= closedAt;
  return Boolean(line) && !otherSpokeBetween && startedAt - line.endedAt <= pauseMs &&
    line.text.length + text.length < MAX_TURN_CHARS;
}

// A turn is a question if any sentence in it is one, or the whole of it reads as one.
export function turnRaisesQuestion(parts, mode) {
  return [...parts, parts.join(' ')].some((text) => shouldAnswer(text, mode));
}

function firstFour(text) {
  return text.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim().split(/\s+/).slice(0, 4).join(' ');
}

// True when `text` is the already-asked question with only a little more on the end.
export function isNearlySame(asked, text) {
  return firstFour(asked) === firstFour(text) && text.length < asked.length + 25;
}

// A heading is kept in the list of pointers, marked, so that order and typing stay simple.
export const HEADING = '# ';
export const isHeading = (point) => point.startsWith(HEADING);
const asText = (point) => (isHeading(point) ? `${point.slice(HEADING.length)}:` : `- ${point}`);

export function parseAnswer(raw) {
  const out = { asked: '', points: [], table: [], check: false, diagram: '' }; // table: rows of cells, headings first
  let drawing = null; // lines of a diagram still being received
  for (const original of raw.split('\n')) {
    const line = original.trim();
    let m;
    if (drawing) {
      if (line.startsWith('```')) {
        out.diagram = drawing.join('\n').trim();
        drawing = null;
      } else {
        drawing.push(original.replace(/\r$/, ''));
      }
    } else if ((m = line.match(/^ASKED:\s*(.+)/i))) {
      out.asked = m[1].replaceAll('**', '');
    } else if (/^```\s*mermaid/i.test(line)) {
      drawing = [];
    } else if (line.startsWith('|')) {
      const cells = line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.replace(/\*\*|`/g, '').trim());
      if (!cells.every((cell) => /^[-: ]*$/.test(cell))) out.table.push(cells); // skips the ruling under the headings
    } else if ((m = line.match(/^[-•*]\s+(.*)/))) out.points.push(m[1].replaceAll('**', ''));
    else if ((m = line.match(/^#{1,3}\s+(.+)/))) out.points.push(`${HEADING}${m[1]}`);
    else if ((m = line.match(/^CHECK:\s*(yes|no)/i))) out.check = m[1].toLowerCase() === 'yes';
  }
  return out;
}

// A pointer opens with a few words and a colon, shown in bold so the answer can be taken in at a glance.
// Returns [lead, rest]; lead is '' when the pointer has none.
export function splitLead(point) {
  const m = point.match(/^([^:]{2,60}:)(\s.*)$/);
  return m && m[1].trim().split(/\s+/).length <= 5 ? [m[1], m[2]] : ['', point];
}

// The question as the model understood it, with misheard words put right; as heard until that arrives.
export const questionOf = (entry) => entry.answer.asked || entry.question;

// A Long answer is explained point by point, each fetched when the reader reaches it.
// A comparison is explained by table row; any other answer by pointer.
export function detailTargets(answer) {
  const [head, ...rows] = answer.table;
  if (rows.length) {
    return rows.map((row) => ({ key: row[0], about: `${row[0]}: ${head.slice(1).map((name, i) => `${name} - ${row[i + 1] ?? ''}`).join('; ')}` }));
  }
  return answer.points.filter((p) => !isHeading(p) && !p.startsWith('Not clear')).map((p) => ({ key: p, about: p }));
}

// The lines of one explanation, with **highlights** left in.
export function parseDetail(raw) {
  const rows = raw.split('\n').map((row) => row.trim());
  return {
    lines: rows.map((row) => row.match(/^[-•*]\s+(.*)/)?.[1]).filter(Boolean),
    check: rows.some((row) => /^CHECK:\s*yes/i.test(row))
  };
}

// Splits a line at its highlights: the odd-numbered pieces are the highlighted ones.
export const highlightParts = (text) => text.split('**');

// The explanations fetched so far, as plain text.
function detailText(entry) {
  return detailTargets(entry.answer).flatMap(({ key }) => {
    const lines = parseDetail(entry.details?.[key]?.raw ?? '').lines;
    return lines.length ? [`${splitLead(key)[0] || `${key}:`}`, ...lines.map((line) => `  - ${line.replaceAll('**', '')}`)] : [];
  });
}

// The main points of an answer, listed at the top: each table row's basis, or else each pointer's lead.
// Lines under a table only explain it, so they add no points.
export function mainPoints(answer) {
  const leads = answer.points.filter((p) => !isHeading(p)).map((p) => splitLead(p)[0].slice(0, -1));
  const rows = answer.table.slice(1).map((row) => row[0]);
  const all = (rows.length ? rows : leads).filter(Boolean);
  return all.length > 1 ? all : [];
}

const summary = (answer) => (mainPoints(answer).length ? [`Points: ${mainPoints(answer).join(', ')}`] : []);
const tableText = (table) => table.map((row) => `| ${row.join(' | ')} |`);

// The opening part of a pointer to show in bold: its lead, or the whole of a bare name in a list of parts.
export function boldPart(point) {
  const [lead] = splitLead(point);
  if (lead) return lead;
  const name = point.trim().split(/\s+/).length <= 5 && !/[.?!]$/.test(point.trim());
  return name ? point : '';
}

const fenced = (diagram) => (diagram ? ['```mermaid', diagram, '```'] : []);

export function typedLength(answer) {
  return answer.points.reduce((n, p) => n + p.length, 0);
}

// The pointers visible after `shown` characters have been typed.
export function typedSlice(answer, shown) {
  const points = [];
  let rest = shown;
  for (const point of answer.points) {
    if (rest <= 0) break;
    points.push(point.slice(0, rest));
    rest -= point.length;
  }
  return points;
}

// About 60 characters a second, faster when the stream is ahead.
export function typingStep(backlog, seconds) {
  return Math.min(backlog, Math.max(60, backlog * 4) * seconds);
}

export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function chatText(entry) {
  const a = entry.answer;
  return [`Q: ${questionOf(entry)}`, ...summary(a), ...tableText(a.table), ...a.points.map(asText), ...detailText(entry), ...fenced(a.diagram)].join('\n');
}

// `entries` are in the order asked.
export function notesText({ title, date, entries }) {
  const out = [title || 'Meeting notes', date.toLocaleDateString(), '', 'QUESTIONS AND ANSWERS'];
  const finished = entries.filter((e) => !e.pending);
  if (!finished.length) out.push('None yet.');
  finished.forEach((e, i) => {
    out.push(`${i + 1}. [${clock(e.elapsed)}] ${questionOf(e)}`);
    if (e.failed) return out.push('   No model answered');
    out.push(...[...summary(e.answer), ...tableText(e.answer.table), ...e.answer.points.map(asText), ...detailText(e)].map((line) => `   ${line}`));
    if (e.answer.check) out.push('   Check before quoting.');
    if (e.answer.diagram) out.push(...`\`\`\`mermaid\n${e.answer.diagram}\n\`\`\``.split('\n').map((line) => `   ${line}`));
  });

  const pinned = finished.filter((e) => e.pinned);
  if (pinned.length) out.push('', 'PINNED', ...pinned.map((e) => `- ${questionOf(e)} -> ${e.answer.points[0] ?? e.answer.table[1]?.join(', ') ?? 'no answer'}`));

  const followUps = finished.filter((e) => e.failed);
  out.push('', 'FOLLOW-UPS');
  if (!followUps.length) out.push('None.');
  else out.push(...followUps.map((e) => `- ${e.question} (no model answered)`));
  return out.join('\n');
}
