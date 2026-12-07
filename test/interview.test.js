import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuestion, parseReport, averageScore, reportText, splitFollowUp, gapFocus, coachStats, splitStar, addSession, trend, compareText, parseGroups, prepText } from '../public/interview-logic.js';

test('the question is the first dash line, quotes removed', () => {
  assert.equal(parseQuestion('- "How would you design a queue: with retries?"\n'), 'How would you design a queue: with retries?');
  assert.equal(parseQuestion('Tell me about a hard project.'), 'Tell me about a hard project.');
  assert.equal(parseQuestion(''), '');
});

test('a report gives a clamped score and lead/text items', () => {
  const r = parseReport('SCORE: 12\n- Strength: Clear **structure**.\n- Improve: Add a number.\nrubbish');
  assert.equal(r.score, 10);
  assert.deepEqual(r.items, [{ lead: 'Strength', text: 'Clear structure.' }, { lead: 'Improve', text: 'Add a number.' }]);
  assert.equal(parseReport('- Gap: x').score, null);
});

test('average ignores unmarked answers; report text lists every turn', () => {
  assert.equal(averageScore([{ score: 6 }, { score: 7 }, { score: null }]), 6.5);
  assert.equal(averageScore([]), null);
  const text = reportText({ role: 'Architect', turns: [{ q: 'Q?', a: '', score: 0, items: [{ lead: 'Skipped', text: 'none' }] }], summary: { score: 3, items: [{ lead: 'Gap', text: 'depth' }] } });
  assert.match(text, /Mock interview: Architect/);
  assert.match(text, /\(skipped\)/);
  assert.match(text, /Overall: 3\/10/);
});

test('the follow-up line is separated, and "none" means no follow-up', () => {
  const items = parseReport('SCORE: 5\n- Improve: more detail\n- Follow-up: What was the scale?').items;
  const r = splitFollowUp(items);
  assert.equal(r.followUp, 'What was the scale?');
  assert.deepEqual(r.items.map((i) => i.lead), ['Improve']);
  assert.equal(splitFollowUp([{ lead: 'Follow-up', text: 'none' }]).followUp, '');
});

test('gap focus lists only missing and thin areas', () => {
  const text = gapFocus([{ lead: 'Strong match', text: 'Azure' }, { lead: 'Missing', text: 'Kubernetes' }, { lead: 'Thin evidence', text: 'team lead' }]);
  assert.equal(text, 'Kubernetes | team lead');
});

test('coaching counts words, pace and fillers', () => {
  const text = 'Um so basically I led the migration, you know, and um we moved forty services in six months without downtime.';
  const c = coachStats({ text, speakingMs: 6000 });
  assert.equal(c.words, 20);
  assert.equal(c.wpm, 200);
  assert.equal(c.pace, 'fast');
  assert.equal(c.fillerTotal, 4);
  assert.deepEqual(c.fillers[0], ['um', 2]);
  assert.equal(c.length, 'short');
  assert.ok(c.notes.length >= 2);
  assert.equal(coachStats({ text, speakingMs: 0 }).wpm, null);
  assert.match(coachStats({ text: 'word '.repeat(100), speakingMs: 40000 }).notes[0], /Good delivery/);
});

test('the STAR line is read, and n/a means not a behavioural question', () => {
  const items = parseReport('SCORE: 6\n- STAR: S=yes T=partial A=yes R=no\n- STAR tip: Say what the result was.\n- Improve: x').items;
  const r = splitStar(items);
  assert.deepEqual(r.star, { s: 'yes', t: 'partial', a: 'yes', r: 'no' });
  assert.equal(r.tip, 'Say what the result was.');
  assert.deepEqual(r.items.map((i) => i.lead), ['Improve']);
  assert.equal(splitStar([{ lead: 'STAR', text: 'n/a' }]).star, null);
  assert.equal(splitStar([{ lead: 'Improve', text: 'x' }]).star, null);
});

test('history keeps sessions in date order, replaces by id and caps the count', () => {
  let h = [];
  h = addSession(h, { id: 'a', at: 2, score: 5 });
  h = addSession(h, { id: 'b', at: 1, score: 3 });
  assert.deepEqual(h.map((s) => s.id), ['b', 'a']);
  h = addSession(h, { id: 'a', at: 2, score: 7 });
  assert.equal(h.length, 2);
  assert.equal(h.at(-1).score, 7);
  let many = [];
  for (let i = 0; i < 40; i++) many = addSession(many, { id: String(i), at: i, score: 5 });
  assert.equal(many.length, 30);
  assert.equal(many[0].id, '10');
});

test('trend and comparison wording', () => {
  const t = trend([{ id: 'a', at: 1, score: 4 }, { id: 'b', at: 2, score: 7 }, { id: 'c', at: 3, score: null }]);
  assert.equal(t.best, 7);
  assert.equal(t.average, 5.5);
  assert.equal(t.delta, null); // the newest session was not marked
  const up = trend([{ score: 4 }, { score: 7 }]);
  assert.equal(compareText(up), 'Up 3 from your last session (4/10).');
  assert.equal(compareText(trend([{ score: 6 }, { score: 6 }])), 'Same as your last session (6/10).');
  assert.equal(compareText(trend([{ score: 6 }])), '');
});

test('preparation lists are grouped under each Question line', () => {
  const lines = [
    '- Note: ignored',
    '- Question: Why us?',
    '- Why asked: fit',
    '- Answer: Because [a real reason].',
    '- Question: Biggest win?',
    '- Answer: Cut costs.'
  ];
  const groups = parseGroups(parseReport(lines.join(String.fromCharCode(10))).items);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].fields.map((f) => f.lead), ['Why asked', 'Answer']);
  assert.equal(groups[1].question, 'Biggest win?');
  const text = prepText('Bank', groups).split(String.fromCharCode(10));
  assert.equal(text[2], '1. Why us?');
  assert.equal(text[3], '   Why asked: fit');
});
