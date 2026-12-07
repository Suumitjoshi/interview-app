import { SPEAKERS, CLIENT, shouldAnswer, continuesTurn, turnRaisesQuestion, isNearlySame, parseAnswer, typedLength, typedSlice, typingStep, isHeading, boldPart, splitLead, mainPoints, fixTerms, questionOf, detailTargets, parseDetail, highlightParts, HEADING, clock, chatText, notesText } from './logic.js';
import { requestAnswer } from './answer-stream.js';
import { drawDiagram } from './diagram.js';
import { createWebSpeechRecognizer } from './speech/recognizer.js';
import { createLocalRecognizer } from './speech/local.js';
import { createMock } from './mock.js';
import { initKeys } from './keys.js';
import { initSummary } from './summary.js';

const $ = (id) => document.getElementById(id);

// Builds an element. Text is always set as text, never as markup.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== false && c !== ''));
  return node;
}

/* ---------- settings ---------- */
const STORE = 'mrp.settings.v1';
const settings = {
  title: '', primary: 'google', fallback: 'claude', timeout: 2.5, trigger: 'auto', typing: false, prepare: true,
  detect: 'views', pause: 6, length: 'standard', domain: 'Any topic', autoHide: true, hideUnknown: true, keepListening: true,
  source: 'mic', // desktop only: 'mic' (room microphone, reliable) or 'system' (the computer's own sound)
  format: 'script', tone: 'architect', instructions: '', // how answers read, and the user's own context
  role: 'technical-architect', roleCustom: '', // the user's role; answers are framed for it
  stack: '', background: '' // the user's cloud/tech stack and CV gist, so answers fit them
};
try {
  Object.assign(settings, JSON.parse(localStorage.getItem(STORE) || '{}'));
} catch { /* storage unavailable: defaults apply */ }

// One-time migrations of saved settings. system-audio capture proved unreliable, so move anyone
// saved on it to the microphone; and answering is now automatic by default. Each runs once; the
// user can change either back in Settings afterwards.
try {
  if (localStorage.getItem('mrp.sourceReset') !== '1') {
    if (settings.source === 'system') settings.source = 'mic';
    localStorage.setItem('mrp.sourceReset', '1');
    localStorage.setItem(STORE, JSON.stringify(settings));
  }
  if (localStorage.getItem('mrp.autoTrigger') !== '1') {
    if (settings.trigger === 'manual') settings.trigger = 'auto';
    localStorage.setItem('mrp.autoTrigger', '1');
    localStorage.setItem(STORE, JSON.stringify(settings));
  }
  // The read-aloud script is a better default than short-note pointers.
  if (localStorage.getItem('mrp.scriptFormat') !== '1') {
    if (settings.format === 'pointers') settings.format = 'script';
    localStorage.setItem('mrp.scriptFormat', '1');
    localStorage.setItem(STORE, JSON.stringify(settings));
  }
} catch { /* storage unavailable */ }

function save() {
  try { localStorage.setItem(STORE, JSON.stringify(settings)); } catch { /* not persisted */ }
}

for (const input of document.querySelectorAll('[data-setting]')) {
  const key = input.dataset.setting;
  const prop = input.type === 'checkbox' ? 'checked' : 'value';
  input[prop] = settings[key];
  const live = prop === 'value' && (input.tagName === 'INPUT' || input.tagName === 'TEXTAREA');
  input.addEventListener(live ? 'input' : 'change', () => {
    settings[key] = input[prop];
    save();
    if (key === 'detect' && settings.detect === 'manual') clearReady();
    if (key === 'source') { recognizer?.setSource?.(settings.source); showSource(); }
    if (key === 'role') showRoleCustom();
    if (key === 'title') showBarTitle();
    applyVisibility();
  });
}
// The meeting name now lives on the setup screen (data-setting="title"); the bar shows it read-only.
function showBarTitle() {
  const bar = $('barTitle');
  if (bar) bar.textContent = settings.title?.trim() || 'Meeting Panel';
}

// The free-text role field is shown only when "Something else…" is chosen.
function showRoleCustom() {
  const field = $('roleCustomField');
  if (field) field.hidden = settings.role !== 'custom';
}
showRoleCustom();

/* ---------- state ---------- */
const lines = [];
const entries = []; // newest first
let current = null;
let meetingOn = false;
let meetingStart = Date.now();
let meetingEnd = null;
let partial = '';
let ready = null; // question heard and waiting for Get answer
let fired = null; // { text, entry } answer started from words still being spoken
let interimRow = null;
let manualHidden = false;
let shareState = 'off';
let micPausedByHide = false;
let speaker = CLIENT; // who is talking now
let closedAt = 0; // when someone other than the client was last chosen
let flushing = false;
const desktop = window.desktop; // present only in the desktop app
let phraseAt = null; // when the phrase being heard began
let speechLoading = false; // desktop: the speech model is not in yet
let micState = 'off';

/* ---------- tabs ---------- */
const tabs = [...document.querySelectorAll('[role=tab]')];
for (const tab of tabs) {
  tab.addEventListener('click', () => {
    if (tab.dataset.tab === 'set') return openSettings(); // Settings is a screen of its own
    for (const other of tabs) {
      if (other.dataset.tab === 'set') continue;
      other.setAttribute('aria-selected', String(other === tab));
      $(`tab-${other.dataset.tab}`).hidden = other !== tab;
    }
    if (tab.dataset.tab === 'notes') renderNotes();
    else loadSoon();
  });
}

/* ---------- who is speaking ---------- */
const recording = () => speaker === CLIENT;

function renderSpeakers() {
  $('speakers').replaceChildren(el('span', { className: 'hint', textContent: 'Speaking now' }), ...SPEAKERS.map((name, id) => {
    const b = el('button', { type: 'button', className: 'small' }, `${name} `, el('kbd', { textContent: String(id) }));
    b.setAttribute('aria-pressed', String(id === speaker));
    b.addEventListener('click', () => setSpeaker(id));
    return b;
  }));
}

// Choosing anyone but the client stops the listening, so their words are never taken down.
// The desktop recognizer leaves the microphone open while discarding, so it can resume at once.
function setSpeaker(id) {
  if (id === speaker) return;
  if (recording()) {
    // Keep what the client had said up to now. The desktop engine sends it itself when stopped.
    if (partial && !desktop) heardFinal(partial);
    partial = '';
    phraseAt = null;
    showPartial('');
    closedAt = Date.now();
  }
  speaker = id;
  renderSpeakers();
  if (!meetingOn || micPausedByHide) return;
  if (recording()) recognizer?.start();
  else if (recognizer?.pause) recognizer.pause();
  else recognizer?.stop();
}

/* ---------- transcript ---------- */
const KEPT_LINES = 2; // the current message and the one before it; older ones are removed

function trimLines() {
  while (lines.length > KEPT_LINES) {
    const old = lines.shift(); // an answer still due for it is left to run
    old.row.remove();
    old.row = old.paint = null; // its answer may still point at it: let go of the screen parts
  }
}

function scrollFeed() {
  $('feed').scrollTop = $('feed').scrollHeight;
}

function showPartial(text) {
  if (!text) {
    interimRow?.remove();
    interimRow = null;
    return;
  }
  $('feedEmpty')?.remove();
  if (!interimRow) {
    interimRow = el('div', { className: 'line interim' }, el('div', { className: 'who', textContent: SPEAKERS[CLIENT] }), el('div', { className: 't' }));
    interimRow.setAttribute('aria-hidden', 'true');
    $('feed').append(interimRow);
  }
  interimRow.lastChild.textContent = text;
  scrollFeed();
}

function addLine(text) {
  $('feedEmpty')?.remove();
  const line = { text, parts: [text], isQuestion: false, endedAt: Date.now(), timer: null };
  lines.push(line);

  const answerBtn = el('button', { type: 'button', className: 'small', textContent: 'Answer' });
  answerBtn.addEventListener('click', () => {
    if (ready === line) clearReady();
    ask(line.text, line);
  });
  const body = el('div', { className: 't' });
  const row = el('div', {}, el('div', { className: 'who', textContent: SPEAKERS[CLIENT] }), body, answerBtn);

  line.paint = () => {
    line.isQuestion = turnRaisesQuestion(line.parts, settings.detect);
    body.replaceChildren(line.text, line.isQuestion ? el('span', { className: 'tag', textContent: 'Question' }) : '');
    row.className = line.isQuestion ? 'line q' : 'line';
  };
  line.paint();
  line.row = row;
  $('feed').insertBefore(row, interimRow);
  trimLines();
  $('clearBtn').disabled = false;
  scrollFeed();
  return line;
}

function setReady(value) {
  ready = value;
  $('readyChip').hidden = false;
  prepareSoon(value);
}
function clearReady() {
  ready = null;
  $('readyChip').hidden = true;
}

/* ---------- when the answer starts ---------- */
const AUTO_QUIET_MS = 2500; // silence that suggests the question is finished

// The last line, if words starting at `startedAt` are the client carrying on after a pause.
function openTurn(startedAt, text) {
  const line = lines.at(-1);
  const pauseMs = 1000 * (Number(settings.pause) || 0);
  return continuesTurn(line, startedAt, pauseMs, text, closedAt) ? line : null;
}

function waitThenAnswer(line) {
  clearTimeout(line.timer);
  line.timer = setTimeout(() => {
    if (recognizer?.busy?.()) return waitThenAnswer(line); // more words are on the way
    ask(line.text, line);
  }, AUTO_QUIET_MS);
}

const PREPARE_QUIET_MS = 700;

// Works out the answer while the question waits, so that Get answer shows it at once.
function prepareSoon(line) {
  clearTimeout(line.prepTimer);
  if (!settings.prepare || settings.trigger !== 'manual') return;
  line.prepTimer = setTimeout(() => {
    if (recognizer?.busy?.()) return prepareSoon(line); // still talking
    if (line.prepared?.question === line.text && !line.prepared.failed) return;
    if (entries.some((e) => e.line === line && e.question === line.text)) return;
    line.prepared = ask(line.text, line, { quiet: true });
  }, PREPARE_QUIET_MS);
}

function heardPartial(text) {
  if (!recording() || text === partial) return;
  partial = text;
  if (text) phraseAt ??= Date.now();
  showPartial(text);
  if (!text) return;
  const turn = openTurn(phraseAt, text);
  // Still talking: hold back the automatic answer.
  if (turn?.isQuestion && settings.trigger === 'auto' && !fired) waitThenAnswer(turn);
  if (settings.trigger === 'manual') {
    $('readyChip').hidden = !(shouldAnswer(text, settings.detect) || ready);
  }
}

// `timing` comes with text that arrives after the words were spoken, possibly after a switch.
function heardFinal(text, timing) {
  if (!timing && !recording()) return;
  const startedAt = timing?.startedAt ?? phraseAt ?? Date.now();
  const endedAt = timing?.endedAt ?? Date.now();
  partial = '';
  phraseAt = null;
  showPartial('');
  if (!text) return;

  let line = openTurn(startedAt, text);
  if (line) {
    line.parts.push(text);
    line.text = fixTerms(line.parts.join(' ')); // after joining: a pause may split the phrase
    line.paint();
    scrollFeed();
  } else {
    line = addLine(fixTerms(text));
  }
  line.endedAt = endedAt;

  if (fired) {
    // An answer was started mid-sentence: it belongs to this line.
    fired.entry.line = line;
    dropEntries(line, fired.entry);
    fired = null;
  }

  const answered = entries.find((e) => e.line === line);
  if (answered && isNearlySame(answered.question, line.text)) {
    // Same question with a few more words: keep the answer, correct its wording.
    clearTimeout(line.timer);
    answered.question = line.text;
    if (ready === line) clearReady();
    $('readyChip').hidden = !ready;
    renderAnswer();
    renderLog();
  } else if (!line.isQuestion) {
    $('readyChip').hidden = !ready;
  } else if (settings.trigger === 'auto') {
    waitThenAnswer(line);
  } else {
    setReady(line);
  }
}

async function getAnswerNow() {
  if (flushing) return;
  const midSentence = recognizer?.busy?.();
  if (midSentence) {
    // Desktop: collect the last words still inside the speech engine.
    flushing = true;
    $('status').textContent = 'Writing down what was said…';
    await recognizer.flush();
    flushing = false;
    renderAnswer();
  }
  if (partial.length > 3) {
    clearReady(); // mid-sentence: answer the whole turn heard so far
    const turn = openTurn(phraseAt ?? Date.now(), partial);
    const text = turn ? `${turn.text} ${partial}` : partial;
    fired = { text, entry: ask(text, turn) };
    return;
  }
  const line = (midSentence ? null : ready) || lines.at(-1);
  if (!line) return;
  clearReady();
  ask(line.text, line);
}

// One line has one answer: a newer one takes the place of the older.
function dropEntries(line, keep) {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i] === keep || entries[i].line !== line) continue;
    if (keep) keep.pinned ||= entries[i].pinned;
    entries.splice(i, 1);
  }
}

/* ---------- answers ---------- */
// Puts an answer on screen, in place of any earlier one for the same line.
function present(entry) {
  const { line } = entry;
  if (line) {
    clearTimeout(line.timer);
    clearTimeout(line.prepTimer);
    entry.pinned ||= entries.some((e) => e.line === line && e.pinned);
    dropEntries(line);
  }
  entries.unshift(entry);
  current = entry;
  renderAnswer();
  renderLog();
}

// `quiet` works an answer out without showing it yet.
function ask(heard, line, { quiet = false } = {}) {
  const question = fixTerms(heard);
  const prepared = line?.prepared;
  if (!quiet && prepared && !prepared.failed && isNearlySame(prepared.question, question)) {
    line.prepared = null;
    Object.assign(prepared, { question, elapsed: Date.now() - meetingStart });
    if (!prepared.pending) Object.assign(prepared, { shown: Infinity, status: 'Ready' });
    present(prepared);
    return prepared;
  }
  const started = performance.now();
  const at = lines.indexOf(line); // -1 for no line, or one already removed
  const upto = line ? Math.max(0, at) : lines.length;
  const entry = {
    question,
    line,
    elapsed: Date.now() - meetingStart,
    answer: parseAnswer(''),
    pending: true,
    failed: false,
    pinned: false,
    shown: settings.typing ? 0 : Infinity,
    status: 'Working…',
    deep: settings.length === 'detailed', // explanations are fetched as they are scrolled to
    details: {}
  };
  entry.recent = lines.slice(Math.max(0, upto - 3), upto).map((l) => l.text);
  // The pending state is on screen before any network work.
  if (!quiet) present(entry);

  const seconds = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;
  const update = () => { if (current === entry) scheduleRender(); };
  let raw = '';
  let first = '';

  const body = {
    question,
    recent: entry.recent,
    settings: {
      primary: settings.primary, fallback: settings.fallback, timeout: settings.timeout,
      length: settings.length, domain: settings.domain,
      format: settings.format, tone: settings.tone, instructions: settings.instructions,
      role: settings.role === 'custom' ? settings.roleCustom : settings.role,
      stack: settings.stack, background: settings.background
    }
  };
  entry.settings = body.settings;

  requestAnswer(body, (event, data) => {
    if (event === 'status') {
      if (data.switching) entry.status = 'Trying the backup…';
    } else if (event === 'chunk') {
      raw += data.text;
      // The corrected question is only taken once its line has arrived whole.
      entry.answer = parseAnswer(raw.replace(/^ASKED:[^\n]*$/im, (row, at) => (raw.indexOf('\n', at) < 0 ? '' : row)));
      if (entry.answer.asked && !entry.named) { entry.named = true; renderLog(); }
      if (!first && (entry.answer.points.length || entry.answer.table.length > 1)) {
        first = seconds();
        entry.status = 'Writing…';
      }
    } else if (event === 'reset') {
      raw = '';
      first = '';
      entry.answer = parseAnswer('');
      entry.named = false;
      entry.shown = settings.typing ? 0 : Infinity;
    } else if (event === 'done') {
      entry.pending = false;
      entry.status = `Answered in ${seconds()}`;
    } else if (event === 'failed') {
      fail(entry);
    }
    update();
    if (event === 'done' || event === 'failed') renderLog();
  })
    .catch(() => {})
    .finally(() => {
      if (!entry.pending) return;
      fail(entry); // server unreachable or the stream was cut
      update();
      renderLog();
    });

  return entry;
}

function fail(entry) {
  entry.pending = false;
  entry.failed = true;
  entry.answer = parseAnswer('');
  entry.status = 'No model answered';
}

/* ---------- rendering ---------- */
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => { renderQueued = false; renderAnswer(); }, 16);
}

const isTyped = (e) => !e.pending && e.shown >= typedLength(e.answer);

function renderAnswer() {
  const box = $('answer');
  const entry = current;
  $('status').textContent = entry ? entry.status : '';
  if (!entry) return box.replaceChildren(el('span', { className: 'muted', textContent: 'Waiting for a question.' }));

  const parts = [el('p', { className: 'qline', textContent: questionOf(entry) })];
  const a = entry.answer;

  if (entry.failed) {
    const retry = el('button', { type: 'button', className: 'small', textContent: 'Try again' });
    retry.addEventListener('click', () => ask(entry.question, entry.line));
    parts.push(el('p', { className: 'direct', textContent: 'No model answered' }),
      el('p', { className: 'hint', textContent: 'Check the server is running and its keys are set, then try again.' }),
      el('div', { className: 'actions' }, retry));
  } else if (!a.points.length && !a.table.length && !a.diagram) {
    parts.push(loading());
  } else {
    const done = isTyped(entry);
    const points = typedSlice(a, entry.shown);
    const targets = entry.deep && done && !entry.pending ? detailTargets(a) : [];
    const main = mainPoints(a);
    if (main.length) parts.push(el('p', { className: 'summary' }, el('strong', { textContent: 'Points: ' }), main.join(', ')));
    if (a.table.length && (done || entry.shown === Infinity)) parts.push(tableBox(a.table));
    parts.push(el('ul', {}, ...points.map((p, i) => {
      const heading = isHeading(a.points[i]);
      // The lead is found in the whole pointer, so it is bold from the first typed letter.
      const lead = heading ? '' : boldPart(a.points[i]);
      return el('li', { className: heading ? 'head' : '' },
        lead && el('strong', {}, p.slice(0, lead.length)),
        heading ? p.slice(HEADING.length) : p.slice(lead.length),
        !done && i === points.length - 1 && el('span', { className: 'caret' }),
        !a.table.length && targets.some((t) => t.key === a.points[i]) && detailBox(entry, targets.find((t) => t.key === a.points[i])));
    })));
    if (a.table.length) {
      parts.push(...targets.map((target) => el('section', {}, el('h3', { className: 'basis', textContent: target.key }), detailBox(entry, target))));
    }
    if (a.diagram && done) parts.push(diagramBox(entry));
    if (a.check) parts.push(el('div', { className: 'notice', textContent: 'Check this before quoting it to the client.' }));
    if (done) parts.push(actions(entry));
    else if (entry.pending) parts.push(loading());
  }
  box.replaceChildren(...parts);
  // A new answer starts at the top; while it grows, the reader's place is left alone.
  if (shownEntry !== entry) box.scrollTop = 0;
  shownEntry = entry;
  loadSoon();
}
let shownEntry = null;

// Placeholder bars under an answer that is still being written.
const loading = () => el('div', { className: 'loading', role: 'img', ariaLabel: 'More is loading' }, el('i'), el('i'), el('i'));

/* ---------- explanations, loaded on scroll ---------- */
const VISIBLE_AT_ONCE = 4; // requests in flight for what is on screen
const AHEAD_AT_ONCE = 3; // fewer for what is not yet on screen, so a jump down is never stuck behind it
let loadingDetails = 0;
const waitingBoxes = new Map(); // screen box -> what it is waiting for

// One text with its highlights, always set as text.
const highlighted = (text) => highlightParts(text).map((piece, i) => (i % 2 ? el('mark', { textContent: piece }) : piece));

function detailBox(entry, target) {
  const state = entry.details[target.key];
  const box = el('div', { className: 'detail' });
  const { lines, check } = parseDetail(state?.raw ?? '');
  if (lines.length) {
    box.append(el('ul', {}, ...lines.map((line) => {
      const [lead] = splitLead(line.replace(/^\*\*([^*]+?:)\*\*/, '$1'));
      const rest = line.replace(/^\*\*([^*]+?:)\*\*/, '$1').slice(lead.length);
      return el('li', {}, lead && el('strong', { textContent: lead }), ...highlighted(rest));
    })));
    if (check && !state.pending) box.append(el('div', { className: 'hint', textContent: 'Check before quoting.' }));
  }
  if (!state) {
    box.append(el('span', { className: 'hint', textContent: 'Details load when you reach this.' }));
    waitingBoxes.set(box, { entry, target });
  } else if (state.pending) {
    box.append(loading());
  } else if (state.failed) {
    const retry = el('button', { type: 'button', className: 'small', textContent: 'Load details again' });
    retry.addEventListener('click', () => { delete entry.details[target.key]; renderAnswer(); });
    box.append(retry);
  }
  return box;
}

// True when any part of the box can be seen, or lies within `ahead` screens below.
function inView(box, ahead = 0) {
  const mine = box.getBoundingClientRect();
  const area = $('answer');
  const frame = area.getBoundingClientRect();
  const scrolls = getComputedStyle(area).overflowY === 'auto';
  const top = Math.max(0, scrolls ? frame.top : 0);
  const bottom = Math.min(innerHeight, scrolls ? frame.bottom : innerHeight);
  return mine.height > 0 && mine.top < bottom + ahead * (bottom - top) && mine.bottom > top;
}

// Fetches the explanations on screen, then those about to be reached, so they are ready on arrival.
// The rest wait to be scrolled towards.
function loadVisible() {
  for (const [ahead, limit] of [[0, VISIBLE_AT_ONCE], [1.5, AHEAD_AT_ONCE]]) {
    for (const [box, { entry, target }] of waitingBoxes) {
      if (!box.isConnected || entry.details[target.key]) waitingBoxes.delete(box);
      else if (loadingDetails < limit && inView(box, ahead)) {
        waitingBoxes.delete(box);
        loadDetail(entry, target);
      }
    }
  }
}
let loadQueued = false;
function loadSoon() {
  if (loadQueued) return;
  loadQueued = true;
  setTimeout(() => { loadQueued = false; loadVisible(); }, 50);
}
document.addEventListener('scroll', loadSoon, true);
addEventListener('resize', loadSoon);

function loadDetail(entry, target) {
  const state = (entry.details[target.key] = { raw: '', pending: true, failed: false });
  loadingDetails++;
  const update = () => { if (current === entry) scheduleRender(); };
  update();
  const body = { question: questionOf(entry), detail: target.about, recent: entry.recent, settings: entry.settings };
  requestAnswer(body, (event, data) => {
    if (event === 'chunk') state.raw += data.text;
    else if (event === 'reset') state.raw = '';
    else if (event === 'done') state.pending = false;
    update();
  })
    .catch(() => {})
    .finally(() => {
      if (state.pending) Object.assign(state, { pending: false, failed: true, raw: '' });
      loadingDetails--;
      update();
      if (current === entry && !$('tab-notes').hidden) renderNotes();
      loadSoon();
    });
}

// A comparison: headings first, and the first column names the basis of each difference.
function tableBox([head, ...rows]) {
  const row = (cells, first) => el('tr', {}, ...head.map((_, i) => el(i === 0 ? 'th' : first, { textContent: cells[i] ?? '' })));
  return el('table', { className: 'compare' },
    el('thead', {}, row(head, 'th')),
    el('tbody', {}, ...rows.map((cells) => row(cells, 'td'))));
}

// Drawn once per answer; the screen is rebuilt often, so the result is kept on the entry.
function diagramBox(entry) {
  const code = entry.answer.diagram;
  if (entry.drawn?.code !== code) {
    const drawn = (entry.drawn = { code, svg: '', failed: false });
    drawDiagram(code)
      .then((svg) => { drawn.svg = svg; })
      .catch(() => { drawn.failed = true; })
      .finally(() => { if (current === entry) renderAnswer(); });
  }
  if (entry.drawn.failed) return el('pre', { className: 'diagram notes', textContent: code });
  const box = el('div', { className: 'diagram', textContent: entry.drawn.svg ? '' : 'Drawing…' });
  // The one place markup is inserted: SVG made by the drawing library in its strict mode.
  if (entry.drawn.svg) box.innerHTML = entry.drawn.svg;
  return box;
}

function actions(entry) {
  const button = (label, onClick) => {
    const b = el('button', { type: 'button', className: 'small', textContent: label });
    b.addEventListener('click', () => onClick(b));
    return b;
  };
  return el('div', { className: 'actions' },
    button(entry.pinned ? 'Unpin' : 'Pin', () => { entry.pinned = !entry.pinned; renderAnswer(); renderLog(); }),
    button('Copy for chat', (b) => copyText(chatText(entry), b)),
    entry.answer.diagram && button('Copy diagram text', (b) => copyText(entry.answer.diagram, b)));
}

function renderLog() {
  $('count').textContent = entries.length ? `${entries.length} asked` : '';
  $('log').replaceChildren(...entries.map((entry) => {
    const tag = entry.pending ? 'working' : entry.failed ? 'no answer' : 'answered';
    const open = el('button', { type: 'button' }, `${questionOf(entry)} `, el('span', { textContent: `· ${tag}` }));
    open.addEventListener('click', () => { current = entry; entry.shown = Infinity; renderAnswer(); });
    return el('div', { className: entry.pinned ? 'item pinned' : 'item' }, open, entry.pinned && el('span', { className: 'hint', textContent: 'Pinned' }));
  }));
  $('clearBtn').disabled = !entries.length && !lines.length;
  if (!$('tab-notes').hidden) renderNotes();
}

/* ---------- clearing ---------- */
// Empties the transcript, the questions and the answer. A second click confirms, since it cannot be
// undone; a confirmation box would be a separate window that others could see.
let clearArmed = null;
function disarmClear() {
  clearTimeout(clearArmed);
  clearArmed = null;
  $('clearBtn').textContent = 'Clear';
}
$('clearBtn').addEventListener('click', () => {
  if (!clearArmed) {
    $('clearBtn').textContent = 'Click again to clear';
    clearArmed = setTimeout(disarmClear, 3000);
    return;
  }
  disarmClear();
  for (const line of lines) {
    clearTimeout(line.timer);
    clearTimeout(line.prepTimer);
  }
  lines.length = 0;
  entries.length = 0;
  summary.reset();
  current = null;
  fired = null;
  clearReady();
  interimRow = null;
  $('feed').replaceChildren(el('span', { className: 'muted', id: 'feedEmpty', textContent: 'Cleared. What the client says is shown here.' }));
  showPartial(partial); // words being spoken right now are kept
  renderAnswer();
  renderLog();
});

/* ---------- typing effect ---------- */
let lastTick = performance.now();
setInterval(() => {
  const now = performance.now();
  const seconds = (now - lastTick) / 1000;
  lastTick = now;
  const entry = current;
  if (!entry || entry.failed || entry.shown === Infinity) return;
  const total = typedLength(entry.answer);
  if (entry.shown < total) {
    entry.shown += typingStep(total - entry.shown, seconds);
    renderAnswer();
  } else if (!entry.pending) {
    entry.shown = Infinity;
    renderAnswer();
  }
}, 33);

/* ---------- notes and clipboard ---------- */
const currentNotes = () => notesText({ title: settings.title, date: new Date(), entries: [...entries].reverse() });
function renderNotes() {
  $('notes').textContent = currentNotes();
}

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = el('textarea', { value: text });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) return flash(button, 'Copy failed');
  }
  flash(button, 'Copied');
}
function flash(button, label) {
  const original = button.dataset.label || (button.dataset.label = button.textContent);
  button.textContent = label;
  setTimeout(() => { button.textContent = original; }, 1200);
}

$('copyNotes').addEventListener('click', () => copyText(currentNotes(), $('copyNotes')));
$('dlNotes').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([currentNotes()], { type: 'text/plain;charset=utf-8' }));
  const link = el('a', { href: url, download: 'meeting-notes.txt' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

/* ---------- microphone ---------- */
const recognizer = desktop ? createLocalRecognizer({ source: settings.source }) : createWebSpeechRecognizer();
const onSystem = () => desktop && recognizer?.source?.() === 'system';
// Two sets of wording: the room microphone, or the computer's own sound.
const MIC = {
  mic: {
    off: ['Mic off', 'Press Start meeting. Only the client is recorded.'],
    listening: ['Listening', 'Microphone is open while Client is selected.'],
    reconnecting: ['Opening mic', 'Opening the microphone. Wait for Listening.'],
    paused: ['Mic paused', 'Microphone paused. Tap anywhere to resume.'],
    blocked: ['Mic blocked', 'Microphone blocked. Allow it, then tap anywhere to resume.'],
    trouble: ['Speech trouble', 'Could not turn speech into text. Close the app and start it again.']
  },
  system: {
    off: ['Sound off', 'Press Start meeting. Only the client is recorded.'],
    listening: ['Listening', "Hearing the computer's own sound while Client is selected."],
    reconnecting: ['Starting', "Starting to hear the computer's sound. Wait for Listening."],
    paused: ['Paused', 'Paused. Tap anywhere to resume.'],
    blocked: ['No system sound', 'Could not hear the computer. Switch to Microphone in Settings, then tap anywhere.'],
    trouble: ['Speech trouble', 'Could not turn speech into text. Close the app and start it again.']
  }
};
function showMic(state) {
  micState = state;
  const set = onSystem() ? MIC.system : MIC.mic;
  const [chip, banner] = state === 'off' && meetingOn && !recording()
    ? ['Not recording', `Not recording while ${SPEAKERS[speaker]} is selected. Press 1 when the client speaks.`]
    : set[state];
  $('micState').textContent = chip;
  $('micState').className = state === 'listening' ? 'chip live' : 'chip';
  $('micBanner').textContent = speechLoading && state === 'listening'
    ? 'Speech is still loading. What is said now appears in a few seconds.'
    : banner;
}
// Top-bar chip naming the capture source, desktop only.
function showSource() {
  const chip = $('sourceChip');
  if (!chip) return;
  chip.hidden = !desktop;
  chip.textContent = onSystem() ? 'Computer sound' : 'Microphone';
}

if (recognizer) {
  recognizer.onState(showMic);
  recognizer.onPartial(heardPartial);
  recognizer.onFinal(heardFinal);
  // If computer-sound capture cannot start, the recognizer drops to the microphone. Reflect that
  // in the setting, the chip and a short banner so the user is not left wondering.
  recognizer.onFallback?.((to) => {
    settings.source = to;
    save();
    const field = $('sSource');
    if (field) field.value = to;
    showSource();
    // Let the "Listening" state paint first, then leave the reason on screen.
    setTimeout(() => { $('micBanner').textContent = 'Could not hear the computer, so the microphone is used instead. Change this in Settings.'; }, 0);
  });
} else {
  $('micState').textContent = 'Voice not available here';
  $('micBanner').textContent = 'This browser has no speech recognition. Use Chrome or Edge.';
}

function startMeeting() {
  meetingOn = true;
  $('micBtn').textContent = 'End meeting';
  $('micBtn').className = '';
  meetingStart = Date.now();
  meetingEnd = null;
  speaker = CLIENT;
  renderSpeakers();
  recognizer?.start();
  tickClock();
  applyVisibility();
}

function endMeeting() {
  meetingOn = false;
  $('micBtn').textContent = 'Start meeting';
  $('micBtn').className = 'primary';
  meetingEnd = Date.now();
  micPausedByHide = false;
  recognizer?.stop();
  tickClock();
  applyVisibility();
}

$('micBtn').addEventListener('click', () => (meetingOn ? endMeeting() : startMeeting()));

/* ---------- session setup screen ---------- */
// Which of the three screens is showing: the session setup, the live panel, or the mock interview.
let screen = 'setup';
let settingsFrom = 'setup'; // where Back goes from the Settings screen
function showScreen(next) {
  screen = next;
  applyVisibility();
}
// Settings apply to the live meeting and the mock interview alike, so they open from any screen.
function openSettings() {
  if (screen !== 'settings') settingsFrom = screen;
  showScreen('settings');
}
$('settingsBack').addEventListener('click', () => showScreen(settingsFrom));
for (const button of document.querySelectorAll('[data-open-settings]')) button.addEventListener('click', openSettings);
function openPanel() {
  showScreen('panel');
  showBarTitle();
}
function openSetup() {
  if (meetingOn) endMeeting();
  if (mock.isOpen()) mock.close();
  showScreen('setup');
  recognizer?.prepare?.();
}
function openMock() {
  if (meetingOn) endMeeting();
  showScreen('mock');
  mock.open();
}
const mock = createMock({
  recognizer,
  settings,
  restoreHandlers: () => {
    recognizer.onState(showMic);
    recognizer.onPartial(heardPartial);
    recognizer.onFinal(heardFinal);
  }
});
for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => (button.dataset.mode === 'mock' ? openMock() : openSetup()));
}
$('startSession').addEventListener('click', () => { openPanel(); startMeeting(); });
$('editSession').addEventListener('click', openSetup);

function tickClock() {
  $('timer').textContent = meetingOn || meetingEnd ? clock((meetingEnd ?? Date.now()) - meetingStart) : '00:00';
}
setInterval(tickClock, 1000);

const resume = () => { if (meetingOn && !micPausedByHide) recognizer?.resume(); };
document.addEventListener('pointerup', resume, true);
document.addEventListener('keydown', resume, true);

/* ---------- hiding ---------- */
function sharingForcesHide() {
  return (shareState === 'on' && settings.autoHide) || (shareState === 'unknown' && settings.hideUnknown);
}
const isHidden = () => manualHidden || sharingForcesHide();

function applyVisibility() {
  const hidden = isHidden();
  // Every screen is blanked while hidden; only the current one is shown otherwise.
  $('setup').hidden = hidden || screen !== 'setup';
  $('panel').hidden = hidden || screen !== 'panel';
  $('mock').hidden = hidden || screen !== 'mock';
  $('settings').hidden = hidden || screen !== 'settings';
  $('blank').hidden = !hidden;
  const why = manualHidden ? 'hidden by you'
    : !sharingForcesHide() ? 'visible'
      : shareState === 'on' ? 'hidden: sharing is on' : 'hidden: sharing state unknown';
  $('protoState').textContent = `Panel is ${why}${hidden && settings.keepListening ? ' · still listening' : ''}`;

  if (hidden && !settings.keepListening) {
    partial = '';
    phraseAt = null;
    fired = null;
    showPartial('');
    if (meetingOn && !micPausedByHide) {
      micPausedByHide = true;
      recognizer?.stop({ discard: true });
    }
  } else if (micPausedByHide) {
    micPausedByHide = false;
    if (meetingOn && recording()) recognizer?.start();
  }
}

function toggleHidden() {
  if (desktop) return desktop.hide(); // the whole window goes; Ctrl+Alt+H brings it back
  // While sharing forces the panel away, a manual hide can be removed but nothing is revealed.
  if (manualHidden) {
    if (sharingForcesHide()) return;
    manualHidden = false;
  } else if (!sharingForcesHide()) {
    manualHidden = true;
  }
  applyVisibility();
}

$('hideBtn').addEventListener('click', toggleHidden);

/* ---------- keyboard ---------- */
document.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.altKey && e.code === 'KeyH') {
    e.preventDefault();
    toggleHidden();
  } else if (e.key === 'Escape') {
    if (desktop) return desktop.hide();
    manualHidden = true;
    applyVisibility();
  } else if (screen !== 'panel') {
    // Only the live panel has the meeting shortcuts; the other screens have their own keys.
  } else if (e.altKey && e.code === 'KeyA') {
    e.preventDefault();
    getAnswerNow();
  } else if (/^[012]$/.test(e.key) && !e.altKey && !e.ctrlKey && !e.metaKey && !e.target.closest?.('input,select,textarea')) {
    e.preventDefault();
    setSpeaker(Number(e.key));
  } else if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.target.closest?.('input,select,textarea,button')) {
    e.preventDefault();
    getAnswerNow();
  }
});
$('ansBtn').addEventListener('click', getAnswerNow);

// After a mouse or touch click, release focus so that Enter means "Get answer" again.
// Keyboard users keep their focus (their clicks report detail 0).
document.addEventListener('click', (e) => {
  if (e.detail > 0) e.target.closest?.('button')?.blur();
});

/* ---------- PROTOTYPE ONLY: simulated sharing and speech ---------- */
const SAMPLE = [
  [1, 'Good morning everyone, let us start with the status.'],
  [1, 'Before we move on, how do you protect our data once it is in your systems?'],
  [0, 'Sure, how about I start with encryption and access.'],
  [1, 'And what happens if there is a breach? How do you respond?'],
  [2, 'We will cover the report next week.'],
  [1, 'Do you use multi factor authentication for admin access?'],
  [0, 'Yes, we do.'],
  [1, 'Please share your views on our cloud migration plan.']
];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

$('shareSim').addEventListener('change', () => { shareState = $('shareSim').value; applyVisibility(); });
$('play').addEventListener('click', async () => {
  $('play').disabled = true;
  const listening = () => !isHidden() || settings.keepListening;
  for (const [who, sentence] of SAMPLE) {
    setSpeaker(who);
    const words = sentence.split(' ');
    for (let i = 1; i <= words.length; i++) {
      if (listening()) heardPartial(words.slice(0, i).join(' '));
      await wait(180);
    }
    await wait(350);
    if (listening()) heardFinal(sentence);
    await wait(2200);
  }
  setSpeaker(CLIENT);
  $('play').disabled = false;
});

/* ---------- desktop app ---------- */
if (desktop) {
  document.body.classList.add('desktop');
  // Only the desktop window is left out of screen capture, so only it may claim to be private.
  $('privacyChip').textContent = 'Hidden from sharing';
  $('privacyChip').className = 'chip good';
  $('browserWarning').hidden = true;
  $('deskKeys').hidden = false;
  $('sourceField').hidden = false; // choosing the capture source only applies to the desktop app
  showSource();
  $('consent').textContent = 'Get consent from everyone before you start. Transcript text is sent to outside model providers. Speech is written down on this computer.';
  // A drop-down list opens as a separate window that others could see, so lists are shown in place.
  for (const select of document.querySelectorAll('#panel select, #setup select, #mock select, #settings select')) select.size = select.options.length;
  // The speech model takes a few seconds to load. Nothing waits for it: audio heard meanwhile is
  // queued and written down as soon as it is in.
  speechLoading = true;
  fetch('/api/speech').catch(() => {}).finally(() => {
    speechLoading = false;
    if (micState === 'listening') showMic(micState);
  });
  // Wide, short window: the questions asked go under the transcript, leaving the left side to the answer.
  $('feed').parentElement.append($('count').closest('h2'), $('log'));
  $('tab-set').querySelector('.pad').append($('deskKeys'));
  desktop.onCommand((name, value) => {
    if (name === 'answer') getAnswerNow();
    else if (name === 'speaker') setSpeaker(value);
    else if (name === 'visibility') {
      manualHidden = !value;
      applyVisibility();
    }
  });
}

/* ---------- after the meeting ---------- */
// The questions the client raised, oldest first, each with the first few points prepared for it.
const summary = initSummary({
  entries: () => entries.filter((e) => !e.pending && !e.failed).reverse().map((e) => ({
    q: questionOf(e),
    a: e.answer.points.filter((p) => !isHeading(p)).slice(0, 3).join(' ')
  })),
  title: () => settings.title,
  role: () => (settings.role === 'custom' ? settings.roleCustom : settings.role),
  settings
});

/* ---------- model keys ---------- */
// "Add a key" on the setup screens opens the Settings tab, where the keys are entered.
initKeys({
  openSettings
});

/* ---------- start ---------- */
renderSpeakers();
renderAnswer();
renderLog();
showBarTitle();
applyVisibility();
