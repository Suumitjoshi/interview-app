// Mock interview: the interviewer asks questions drawn from the job description and the CV,
// the candidate answers by speaking or typing, and each answer is marked. The questions can be
// read aloud. Text of the job description, CV and answers is only ever sent to /api/interview.
import { requestAnswer } from './answer-stream.js';
import { parseQuestion, parseReport, averageScore, reportText, splitFollowUp, gapFocus, coachStats, splitStar, addSession, trend, compareText, parseGroups, prepText } from './interview-logic.js';

const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== false && c !== ''));
  return node;
}

const STORE = 'mrp.mock.v1';
const HISTORY = 'mrp.mock.history.v1'; // finished sessions: questions, marks and the result, never the answers
const STYLES = { manager: 'Hiring manager', phone: 'Phone screen', panel: 'Panel', deep: 'Technical deep-dive' };
const tts = typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';

export function createMock({ recognizer, settings, restoreHandlers, leave }) {
  const prefs = {
    jd: '', cv: '', role: '', style: 'manager', kind: 'mixed', level: 'realistic', total: 6,
    voiceOut: tts, voiceIn: recognizer ? 'speak' : 'type'
  };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch { /* defaults */ }
  if (!tts) prefs.voiceOut = false;
  if (!recognizer) prefs.voiceIn = 'type';
  let history = [];
  try { history = JSON.parse(localStorage.getItem(HISTORY) || '[]'); } catch { /* none kept */ }
  if (!Array.isArray(history)) history = [];
  const saveHistory = () => { try { localStorage.setItem(HISTORY, JSON.stringify(history)); } catch { /* not saved */ } };
  let sessionId = null;
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(prefs)); } catch { /* not saved */ } };

  let isOpen = false;
  let phase = 'setup'; // setup | asking | answering | marking | feedback | summary
  let turns = [];
  let current = null; // { q, number }
  let summary = null;
  let job = null;
  let token = 0; // bumped whenever the flow moves on, so late results are ignored
  let listening = false;
  let finishing = false;
  let retry = null;
  let spokeMs = 0; // time actually spent speaking this answer, from the engine's phrase timings
  let listenFrom = 0; // when the microphone was opened (used where there are no phrase timings)
  let listenMs = 0;
  let spokenWords = 0;
  let gaps = null; // { score, items } from the fit check
  const mainCount = () => turns.filter((t) => !t.followUp).length;

  /* ---- setup fields ---- */
  const fields = { mJd: 'jd', mCv: 'cv', mRole: 'role', mStyle: 'style', mKind: 'kind', mLevel: 'level', mTotal: 'total', mVoiceOut: 'voiceOut', mVoiceIn: 'voiceIn' };
  for (const [id, key] of Object.entries(fields)) {
    const input = $(id);
    const box = input.type === 'checkbox';
    const prop = box ? 'checked' : 'value';
    input[prop] = prefs[key];
    input.addEventListener(input.tagName === 'SELECT' || box ? 'change' : 'input', () => {
      prefs[key] = key === 'total' ? Number(input.value) : input[prop];
      save();
      if (key === 'voiceOut') { $('mSpeakOut').checked = prefs.voiceOut; if (!prefs.voiceOut) cancelSpeech(); }
      if (key === 'jd' || key === 'cv') check();
    });
  }
  // The same switch sits in the interview header.
  $('mSpeakOut').checked = prefs.voiceOut;
  $('mSpeakOut').addEventListener('change', () => {
    prefs.voiceOut = $('mSpeakOut').checked;
    $('mVoiceOut').checked = prefs.voiceOut;
    save();
    if (!prefs.voiceOut) cancelSpeech();
  });
  if (!tts) { $('mVoiceOut').disabled = true; $('mVoiceOut').checked = false; $('mSpeakOutLabel').hidden = true; $('mVoiceOutHint').textContent = 'This device has no voice to read questions aloud.'; }
  if (!recognizer) { $('mVoiceIn').value = 'type'; $('mVoiceIn').disabled = true; $('mMic').hidden = true; }

  function check() {
    $('mBegin').disabled = !(prefs.jd.trim() || prefs.cv.trim());
    $('mGaps').disabled = !(prefs.jd.trim() && prefs.cv.trim());
    $('mBank').disabled = $('mGaps').disabled;
    $('mAsk').disabled = !prefs.jd.trim();
    if (gaps) { gaps = null; $('mGapCard').hidden = true; } // the texts changed: the old comparison no longer applies
  }

  async function checkFit() {
    const mine = ++token;
    clearProblem();
    $('mGaps').disabled = true;
    $('mGapCard').hidden = false;
    $('mGapScore').replaceChildren();
    loading($('mGapItems'));
    try {
      const report = parseReport(await call('gaps', {}));
      if (mine !== token) return;
      if (!report.items.length) throw new Error('empty');
      const found = { score: report.score, items: report.items };
      renderItems($('mGapItems'), found.items);
      $('mGapScore').replaceChildren(scoreBadge(found.score, 'fit'));
      $('mGapNote').hidden = !gapFocus(found.items);
      gaps = found; // set after rendering: check() clears it whenever the texts change
    } catch {
      if (mine !== token) return;
      $('mGapCard').hidden = true;
      problem('The comparison could not be made.', checkFit);
    }
    $('mGaps').disabled = !(prefs.jd.trim() && prefs.cv.trim());
  }
  $('mGaps').addEventListener('click', checkFit);

  /* ---- showing things ---- */
  function view(name) {
    $('mSetup').hidden = name !== 'setup';
    $('mPrep').hidden = name !== 'prep';
    $('mRun').hidden = name === 'setup' || name === 'prep';
    $('mSummary').hidden = name !== 'summary';
    $('mTurn').hidden = name === 'summary' || name === 'setup';
  }
  const status = (text) => { $('mStatus').textContent = text; };
  function loading(target) {
    target.replaceChildren(el('div', { className: 'loading' }, el('i'), el('i'), el('i')));
  }
  function problem(message, again) {
    retry = again;
    $('mError').replaceChildren(el('span', {}, message), again ? el('button', { type: 'button', className: 'small', onclick: () => again() }, 'Try again') : '');
    $('mError').hidden = false;
  }
  const clearProblem = () => { retry = null; $('mError').hidden = true; };

  function scoreBadge(score, label = '') {
    if (score === null) return el('span', { className: 'm-score none' }, 'Not marked');
    const band = score >= 7 ? 'good' : score >= 4 ? 'mid' : 'low';
    return el('span', { className: `m-score ${band}` }, el('b', {}, String(score)), '/10', label ? ` ${label}` : '');
  }

  function itemNodes(items) {
    return items.map((item) => {
      const hear = tts && /stronger answer|^answer$/i.test(item.lead)
        ? el('button', { type: 'button', className: 'small', onclick: () => speak(item.text) }, 'Hear it')
        : '';
      return el('div', { className: 'm-item' }, el('b', {}, item.lead), el('span', {}, item.text), hear);
    });
  }
  const renderItems = (target, items) => target.replaceChildren(...itemNodes(items));

  const STAR_PARTS = [['s', 'Situation'], ['t', 'Task'], ['a', 'Action'], ['r', 'Result']];
  function renderStar(turn) {
    const box = $('mStar');
    box.hidden = !turn.star;
    if (!turn.star) return;
    $('mStarParts').replaceChildren(...STAR_PARTS.map(([key, name]) =>
      el('span', { className: `m-part ${turn.star[key]}` }, el('b', {}, key.toUpperCase()), ` ${name}`, el('small', {}, turn.star[key] === 'yes' ? 'covered' : turn.star[key] === 'partial' ? 'thin' : 'missing'))));
    $('mStarTip').textContent = turn.starTip || '';
    $('mStarTip').hidden = !turn.starTip;
  }

  function renderCoach(turn) {
    const c = turn.coach;
    $('mCoach').hidden = !c;
    if (!c) return;
    const fmt = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);
    const chip = (label, value, band) => el('span', { className: `m-stat ${band}` }, el('small', {}, label), el('b', {}, value));
    const fill = c.fillers.slice(0, 3).map(([w, n]) => `${w} ×${n}`).join(', ');
    $('mCoachStats').replaceChildren(
      chip('Pace', c.wpm === null ? 'not measured' : `${c.wpm} words/min`, c.pace === 'good' || c.pace === null ? 'ok' : 'warn'),
      chip('Length', `${c.words} words · about ${fmt(c.seconds)}`, c.length === 'good' ? 'ok' : 'warn'),
      chip('Fillers', c.fillerTotal ? `${c.fillerTotal} (${fill})` : 'none', c.fillerLevel === 'low' ? 'ok' : 'warn'));
    $('mCoachNotes').replaceChildren(...c.notes.map((n) => el('li', {}, n)));
  }

  function progress() {
    const n = current?.number ?? mainCount() + 1;
    $('mProgress').textContent = `Question ${Math.min(n, prefs.total)} of ${prefs.total}${current?.followUp ? ' · follow-up' : ''}`;
    $('mBar').style.width = `${Math.round(((phase === 'feedback' ? mainCount() : n - 1) / prefs.total) * 100)}%`;
  }

  /* ---- talking to the server ---- */
  async function call(mode, extra, onText) {
    job?.abort();
    job = new AbortController();
    let text = '';
    let failed = false;
    await requestAnswer({
      mode, ...extra,
      jd: prefs.jd, cv: prefs.cv, role: prefs.role, style: prefs.style, kind: prefs.kind, level: prefs.level, total: prefs.total,
      history: turns.map(({ q, a, score, followUp }) => ({ q: followUp ? `(follow-up) ${q}` : q, a, score })),
      gaps: gaps ? gapFocus(gaps.items) : '',
      primary: settings.primary, fallback: settings.fallback, timeout: Math.max(4, Number(settings.timeout) || 4)
    }, (event, data) => {
      if (event === 'reset') text = '';
      else if (event === 'chunk') { text += data.text; onText?.(text); }
      else if (event === 'failed') failed = true;
    }, job.signal, '/api/interview');
    if (failed || !text.trim()) throw new Error('no answer');
    return text;
  }

  /* ---- reading aloud ---- */
  function cancelSpeech() { if (tts) speechSynthesis.cancel(); }
  function speak(text) {
    return new Promise((resolve) => {
      if (!tts || !text) return resolve();
      cancelSpeech();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = navigator.language || 'en-US';
      const voices = speechSynthesis.getVoices();
      const voice = voices.find((v) => v.lang === u.lang && /natural|online/i.test(v.name)) || voices.find((v) => v.lang === u.lang);
      if (voice) u.voice = voice;
      u.onend = u.onerror = () => resolve();
      speechSynthesis.speak(u);
    });
  }

  /* ---- listening ---- */
  function onPartial(text) { $('mHeard').textContent = text; }
  function onFinal(text, timing) {
    if (!(listening || finishing) || !text) return;
    if (timing) spokeMs += Math.max(0, timing.endedAt - timing.startedAt);
    spokenWords += text.split(/ +/).length;
    const box = $('mAnswer');
    box.value = `${box.value.trim()} ${text}`.trim();
    $('mHeard').textContent = '';
  }
  function onState(state) {
    if (!listening) return;
    const words = {
      listening: 'Listening. Speak your answer.', reconnecting: 'Opening the microphone…',
      paused: 'Microphone paused. Tap anywhere to resume.', blocked: 'Microphone blocked. Allow it, then tap anywhere.',
      trouble: 'Could not turn speech into text. You can type your answer instead.'
    };
    if (words[state]) status(words[state]);
  }

  function startListening() {
    if (!recognizer || listening || phase !== 'answering') return;
    cancelSpeech();
    listening = true;
    listenFrom = Date.now();
    $('mMic').textContent = 'Stop speaking';
    $('mMic').classList.add('live');
    status('Opening the microphone…');
    recognizer.start();
  }

  async function stopListening() {
    if (!listening) return;
    const tail = $('mHeard').textContent.trim();
    finishing = true;
    try { await recognizer.flush?.(); } catch { /* nothing more to collect */ }
    listening = false;
    listenMs += Date.now() - listenFrom;
    if (recognizer.pause) recognizer.pause(); else recognizer.stop();
    // The browser recogniser has no flush: keep the words it had heard but not yet finished.
    if (!recognizer.flush && tail) onFinalTail(tail);
    finishing = false;
    $('mHeard').textContent = '';
    $('mMic').textContent = 'Speak your answer';
    $('mMic').classList.remove('live');
    status('');
  }
  function onFinalTail(text) {
    const box = $('mAnswer');
    box.value = `${box.value.trim()} ${text}`.trim();
  }

  $('mMic').addEventListener('click', () => (listening ? stopListening() : startListening()));

  /* ---- the interview ---- */
  function begin() {
    if (!(prefs.jd.trim() || prefs.cv.trim())) return;
    turns = [];
    summary = null;
    current = null;
    sessionId = crypto.randomUUID();
    clearProblem();
    view('run');
    askNext();
  }

  // Shows a question, reads it aloud if asked, and opens the answer box.
  async function present(q, mine) {
    current.q = q;
    phase = 'answering';
    $('mQuestion').textContent = q;
    $('mAnswer').disabled = false;
    $('mSubmit').disabled = false;
    $('mSkip').disabled = false;
    $('mMic').disabled = false;
    $('mReplay').hidden = !tts;
    status('');
    if (prefs.voiceOut) await speak(q);
    if (mine !== token) return;
    if (prefs.voiceIn === 'speak' && recognizer) startListening();
    else $('mAnswer').focus();
  }

  // Resets the screen for a new question. A follow-up arrives already written; otherwise one is fetched.
  async function askNext(followUp = '') {
    const mine = ++token;
    await stopListening();
    cancelSpeech();
    clearProblem();
    phase = 'asking';
    current = { q: '', number: followUp ? mainCount() : mainCount() + 1, followUp: Boolean(followUp) };
    $('mAnswer').value = '';
    spokeMs = listenMs = spokenWords = 0;
    $('mAnswer').disabled = true;
    $('mFeedback').hidden = true;
    $('mAnswerRow').hidden = false;
    $('mSubmit').disabled = true;
    $('mSkip').disabled = true;
    $('mMic').disabled = true;
    view('run');
    progress();
    $('mReplay').hidden = true;
    if (followUp) return present(followUp, mine);
    loading($('mQuestion'));
    status('The interviewer is thinking of a question…');
    try {
      const q = parseQuestion(await call('question', { number: current.number }));
      if (mine !== token) return;
      if (!q) throw new Error('empty');
      await present(q, mine);
    } catch {
      if (mine !== token) return;
      $('mQuestion').textContent = 'Could not get a question.';
      status('');
      problem('The interviewer could not be reached. Check the connection and keys.', () => askNext());
    }
  }

  async function submit(skipped = false) {
    if (phase !== 'answering') return;
    const mine = ++token;
    await stopListening();
    cancelSpeech();
    const a = skipped ? '' : $('mAnswer').value.trim();
    if (!skipped && !a) { status('Say or type an answer first, or press Skip.'); phase = 'answering'; return; }
    clearProblem();
    const turn = { q: current.q, a, score: null, items: [], followUp: current.followUp, next: '' };
    if (skipped) {
      turn.score = 0;
      turn.items = [{ lead: 'Skipped', text: 'No answer was given to this question.' }];
      return showFeedback(turn);
    }
    phase = 'marking';
    $('mSubmit').disabled = true;
    $('mSkip').disabled = true;
    $('mMic').disabled = true;
    $('mAnswer').disabled = true;
    status('Marking your answer…');
    try {
      const report = parseReport(await call('feedback', { question: current.q, answer: a, followUp: current.followUp }));
      if (mine !== token) return;
      if (!report.items.length) throw new Error('empty');
      const split = splitFollowUp(report.items);
      const marked = splitStar(split.items);
      turn.score = report.score;
      turn.items = marked.items;
      turn.star = marked.star;
      turn.starTip = marked.tip;
      // Delivery coaching only when the answer was spoken (some of it, at least), and not for a skip.
      if (spokenWords > 0) turn.coach = coachStats({ text: a, speakingMs: spokeMs || listenMs });
      turn.next = current.followUp ? '' : split.followUp;
      showFeedback(turn);
    } catch {
      if (mine !== token) return;
      phase = 'answering';
      $('mSubmit').disabled = false;
      $('mSkip').disabled = false;
      $('mMic').disabled = false;
      $('mAnswer').disabled = false;
      status('');
      problem('Your answer could not be marked.', () => submit(false));
    }
  }

  function showFeedback(turn) {
    turns.push(turn);
    phase = 'feedback';
    status('');
    progress();
    $('mAnswerRow').hidden = true;
    $('mFeedback').hidden = false;
    $('mScore').replaceChildren(scoreBadge(turn.score));
    renderStar(turn);
    renderCoach(turn);
    renderItems($('mFeedbackItems'), turn.items);
    $('mFollow').hidden = !turn.next;
    $('mFollowQ').textContent = turn.next;
    $('mNext').textContent = mainCount() >= prefs.total ? 'Finish and see the result' : 'Next question';
    $('mNext').classList.toggle('primary', !turn.next);
    (turn.next ? $('mFollowGo') : $('mNext')).focus();
    if (prefs.voiceOut && turn.score !== null) {
      const spoken = turn.items.filter((i) => /strength|improve/i.test(i.lead)).map((i) => i.text).join(' ');
      speak(`You scored ${turn.score} out of 10. ${spoken}`);
    }
  }

  async function finish() {
    if (!turns.length) return back();
    const mine = ++token;
    await stopListening();
    cancelSpeech();
    clearProblem();
    phase = 'summary';
    view('summary');
    $('mBar').style.width = '100%';
    $('mProgress').textContent = 'Interview finished';
    status('Writing your result…');
    loading($('mSummaryItems'));
    $('mOverall').replaceChildren();
    $('mRecap').replaceChildren();
    try {
      const report = parseReport(await call('summary', {}));
      if (mine !== token) return;
      if (!report.items.length) throw new Error('empty');
      summary = { score: report.score ?? (averageScore(turns) === null ? null : Math.round(averageScore(turns))), items: report.items };
    } catch {
      if (mine !== token) return;
      summary = { score: averageScore(turns) === null ? null : Math.round(averageScore(turns)), items: [] };
      problem('The overall result could not be written, but your questions and marks are below.', finish);
    }
    status('');
    record();
    $('mCompare').textContent = compareText(trend(history));
    $('mOverall').replaceChildren(scoreBadge(summary.score, 'overall'));
    if (summary.items.length) renderItems($('mSummaryItems'), summary.items); else $('mSummaryItems').replaceChildren();
    $('mRecap').replaceChildren(...turns.map((t, i) => el('details', { className: 'm-recap' },
      el('summary', {}, `${t.followUp ? 'Follow-up' : `Q${turns.slice(0, i + 1).filter((x) => !x.followUp).length}`}. ${t.q} `, scoreBadge(t.score)),
      el('p', { className: 'm-yours' }, t.a || '(skipped)'),
      ...t.items.map((item) => el('div', { className: 'm-item' }, el('b', {}, item.lead), el('span', {}, item.text))))));
  }

  /* ---- preparation: question bank and questions to ask them ---- */
  const prep = { bank: null, ask: null }; // last result of each: { key, groups }
  const PREP = {
    bank: { title: 'Question bank', wait: 'Writing likely questions with answers from your CV. They appear as they are written, and it can take up to half a minute.', done: 'Answers use only what your CV supports. Replace anything in [square brackets] with your own real detail, and say them in your own words.' },
    ask: { title: 'Questions to ask them', wait: 'Writing questions…', done: 'Pick three or four to ask at the end. Questions about the job description only: nothing here is assumed about the company.' }
  };
  let prepKind = null;
  const prepOpen = new Set();
  const prepKey = () => JSON.stringify([prefs.jd, prefs.cv, prefs.style, prefs.kind, prefs.level, gaps ? gapFocus(gaps.items) : '']);

  function renderPrep(groups) {
    $('mPrepList').replaceChildren(...groups.map((g, i) => {
      const box = el('details', { className: 'm-prep', open: prepOpen.has(i) || (prepKind === 'ask') },
        el('summary', {}, `${i + 1}. ${g.question}`), ...itemNodes(g.fields));
      box.addEventListener('toggle', () => { if (box.open) prepOpen.add(i); else prepOpen.delete(i); });
      return box;
    }));
  }

  async function openPrep(kind, fresh = false) {
    const mine = ++token;
    await stopListening();
    cancelSpeech();
    clearProblem();
    prepKind = kind;
    phase = 'prep';
    prepOpen.clear();
    view('prep');
    $('mPrepTitle').textContent = PREP[kind].title;
    $('mPrepAgain').disabled = false;
    const key = prepKey();
    if (!fresh && prep[kind]?.key === key) {
      renderPrep(prep[kind].groups);
      $('mPrepNote').textContent = PREP[kind].done;
      return;
    }
    $('mPrepList').replaceChildren(el('div', { className: 'loading' }, el('i'), el('i'), el('i')));
    $('mPrepNote').textContent = PREP[kind].wait;
    $('mPrepAgain').disabled = true;
    try {
      const text = await call(kind, { gaps: gaps ? gapFocus(gaps.items) : '', count: 8 }, (partial) => {
        if (mine !== token) return;
        const groups = parseGroups(parseReport(partial).items);
        if (groups.length) renderPrep(groups);
      });
      if (mine !== token) return;
      const groups = parseGroups(parseReport(text).items);
      if (!groups.length) throw new Error('empty');
      prep[kind] = { key, groups };
      renderPrep(groups);
      $('mPrepNote').textContent = PREP[kind].done;
    } catch {
      if (mine !== token) return;
      $('mPrepList').replaceChildren();
      $('mPrepNote').textContent = '';
      problem('Could not write them.', () => openPrep(kind, true));
    }
    if (mine === token) $('mPrepAgain').disabled = false;
  }
  $('mBank').addEventListener('click', () => openPrep('bank'));
  $('mAsk').addEventListener('click', () => openPrep('ask'));
  $('mPrepAgain').addEventListener('click', () => openPrep(prepKind, true));
  $('mPrepBack').addEventListener('click', () => {
    token++;
    job?.abort();
    cancelSpeech();
    clearProblem();
    phase = 'setup';
    view('setup');
  });
  $('mPrepCopy').addEventListener('click', async () => {
    const groups = prep[prepKind]?.groups;
    if (!groups) return;
    try {
      await navigator.clipboard.writeText(prepText(PREP[prepKind].title, groups));
      $('mPrepCopy').textContent = 'Copied';
    } catch { $('mPrepCopy').textContent = 'Copy blocked'; }
    setTimeout(() => { $('mPrepCopy').textContent = 'Copy'; }, 1500);
  });

  /* ---- practice history ---- */
  function record() {
    if (!sessionId || !summary) return;
    history = addSession(history, {
      id: sessionId, at: Date.now(), role: prefs.role, style: prefs.style, kind: prefs.kind, level: prefs.level,
      score: summary.score, count: turns.filter((t) => !t.followUp).length,
      result: summary.items.slice(0, 8),
      turns: turns.map((t) => ({ q: t.q, score: t.score, followUp: Boolean(t.followUp) }))
    });
    saveHistory();
    renderHistory();
  }

  const band = (score) => (score === null ? 'none' : score >= 7 ? '' : score >= 4 ? 'mid' : 'low');
  function renderHistory() {
    $('mHistory').hidden = !history.length;
    if (!history.length) return;
    const t = trend(history);
    $('mTrendText').textContent = `${t.count} session${t.count === 1 ? '' : 's'} · best ${t.best ?? '-'}/10 · average ${t.average ?? '-'}/10`;
    const recent = history.slice(-12);
    $('mTrend').setAttribute('aria-label', `Overall scores of your last ${recent.length} sessions: ${recent.map((s) => s.score ?? 'not marked').join(', ')}`);
    $('mTrend').replaceChildren(...recent.map((s) => el('i', {
      className: band(s.score), style: `height:${Math.max(4, (s.score ?? 0) * 10)}%`,
      title: `${new Date(s.at).toLocaleDateString()}: ${s.score ?? 'not marked'}/10`
    })));
    $('mHistList').replaceChildren(...[...history].reverse().slice(0, 8).map((s) => el('details', { className: 'm-sess' },
      el('summary', {},
        scoreBadge(s.score ?? null),
        el('b', {}, STYLES[s.style] || 'Interview'),
        s.role ? el('span', {}, s.role) : '',
        el('span', { className: 'm-when' }, new Date(s.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }))),
      ...(s.result || []).map((item) => el('div', { className: 'm-item' }, el('b', {}, item.lead), el('span', {}, item.text))),
      el('ol', { className: 'm-qs' }, ...(s.turns || []).map((q) => el('li', {}, `${q.followUp ? '(follow-up) ' : ''}${q.q} `, scoreBadge(q.score ?? null)))))));
  }
  let clearArmed = null;
  $('mHistClear').addEventListener('click', () => {
    if (!clearArmed) {
      $('mHistClear').textContent = 'Sure? Click again';
      clearArmed = setTimeout(() => { clearArmed = null; $('mHistClear').textContent = 'Clear history'; }, 3000);
      return;
    }
    clearTimeout(clearArmed);
    clearArmed = null;
    $('mHistClear').textContent = 'Clear history';
    history = [];
    saveHistory();
    renderHistory();
  });
  renderHistory();

  /* ---- leaving ---- */
  function release() {
    token++;
    job?.abort();
    cancelSpeech();
    listening = false;
    finishing = false;
    if (recognizer) recognizer.stop({ discard: true });
    $('mMic').classList.remove('live');
  }
  function back() {
    release();
    phase = 'setup';
    turns = [];
    current = null;
    clearProblem();
    view('setup');
    check();
  }

  $('mBegin').addEventListener('click', begin);
  $('mSubmit').addEventListener('click', () => submit(false));
  $('mSkip').addEventListener('click', () => submit(true));
  $('mNext').addEventListener('click', () => (mainCount() >= prefs.total ? finish() : askNext()));
  $('mFollowGo').addEventListener('click', () => askNext(turns.at(-1)?.next || ''));
  $('mEnd').addEventListener('click', () => (turns.length ? finish() : back()));
  $('mAgain').addEventListener('click', back);
  $('mReplay').addEventListener('click', () => speak(current?.q));
  $('mCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(reportText({ role: prefs.role, turns, summary }));
      $('mCopy').textContent = 'Copied';
    } catch { $('mCopy').textContent = 'Copy blocked'; }
    setTimeout(() => { $('mCopy').textContent = 'Copy report'; }, 1500);
  });
  $('mAnswer').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(false); }
  });
  $('mRun').addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });

  return {
    isOpen: () => isOpen,
    open() {
      isOpen = true;
      if (recognizer) {
        recognizer.stop({ discard: true }); // drop the meeting's microphone, if prepared
        // The computer's own sound would pick up the interviewer's voice: the microphone is used here.
        if (recognizer.source?.() === 'system') recognizer.setSource('mic');
        recognizer.onPartial(onPartial);
        recognizer.onFinal(onFinal);
        recognizer.onState(onState);
      }
      if (!prefs.cv.trim() && settings.background?.trim()) {
        prefs.cv = settings.background.trim();
        $('mCv').value = prefs.cv;
      }
      if (phase === 'setup') view('setup');
      check();
    },
    close() {
      isOpen = false;
      release();
      if (phase !== 'summary') phase = 'setup';
      back();
      if (recognizer) {
        restoreHandlers();
        if (recognizer.setSource) recognizer.setSource(settings.source);
      }
    }
  };
}
