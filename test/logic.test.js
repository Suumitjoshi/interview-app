import { continuesTurn, turnRaisesQuestion } from '../public/logic.js';
import { splitLead } from '../public/logic.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldAnswer, isNearlySame, parseAnswer, typedSlice, typingStep, notesText, chatText, mainPoints, boldPart, fixTerms, detailTargets, parseDetail, highlightParts } from '../public/logic.js';
import { isUsable } from '../server/usable.js';

test('question detection follows the three modes', () => {
  assert.ok(shouldAnswer('how do you protect our data', 'views'));
  assert.ok(shouldAnswer('and what happens if there is a breach', 'questions'));
  assert.ok(shouldAnswer('You are certified?', 'questions'));
  assert.ok(shouldAnswer('Please share your views on our migration plan.', 'views'));
  assert.ok(!shouldAnswer('Please share your views on our migration plan.', 'questions'));
  assert.ok(!shouldAnswer('We will cover the report next week.', 'views'));
  assert.ok(!shouldAnswer('Why is that?', 'manual'));
});

test('a slightly longer final line is the same question', () => {
  const asked = 'do you use multi factor';
  assert.ok(isNearlySame(asked, 'Do you use multi factor authentication?'));
  assert.ok(!isNearlySame(asked, 'Do you use multi factor authentication for all admin and remote access today?'));
  assert.ok(!isNearlySame(asked, 'How do you respond?'));
});

test('partial streams parse without showing half labels', () => {
  const a = parseAnswer('- one\n- two\nCHEC');
  assert.deepEqual(a.points, ['one', 'two']);
  assert.equal(a.check, false);
});

test('headings stay in order and read well when copied', () => {
  const answer = parseAnswer('- one line\n# Components\n- Cache\nCHECK: no');
  assert.deepEqual(answer.points, ['one line', '# Components', 'Cache']);
  assert.match(chatText({ question: 'Q', answer }), /- one line\nComponents:\n- Cache/);
});

test('a diagram is taken out of the pointers once it is complete', () => {
  const half = parseAnswer('- order flow\n```mermaid\nflowchart LR\n  A --> B');
  assert.equal(half.diagram, '');
  assert.deepEqual(half.points, ['order flow']);
  const whole = parseAnswer('- order flow\n```mermaid\nflowchart LR\n  A --> B\n```\nCHECK: yes');
  assert.equal(whole.diagram, 'flowchart LR\n  A --> B');
  assert.equal(whole.check, true);
  assert.match(chatText({ question: 'Q', answer: whole }), /```mermaid\nflowchart LR/);
});

test('typing reveals pointers in order and catches up when behind', () => {
  assert.deepEqual(typedSlice({ points: ['efgh', 'ij'] }, 5), ['efgh', 'i']);
  assert.equal(typingStep(10, 0.1), 6);
  assert.ok(typingStep(400, 0.1) > 100);
});

test('notes list pointers, pins and follow-ups', () => {
  const text = notesText({
    title: 'Review', date: new Date(), entries: [
      { question: 'Q one?', elapsed: 65000, pinned: true, answer: parseAnswer('- first\n- second') },
      { question: 'Q two?', elapsed: 70000, failed: true, answer: parseAnswer('') }
    ]
  });
  assert.match(text, /1\. \[01:05\] Q one\?\n   - first/);
  assert.match(text, /PINNED\n- Q one\? -> first/);
  assert.match(text, /FOLLOW-UPS\n- Q two\? \(no model answered\)/);
});

test('a diagram in the notes is indented under its question, after the check line', () => {
  const text = notesText({
    title: 'Review', date: new Date(), entries: [
      { question: 'Show the flow?', elapsed: 5000, answer: parseAnswer('- order flow\n```mermaid\nflowchart LR\n  A --> B\n```\nCHECK: yes') }
    ]
  });
  assert.match(text, /   - order flow\n   Check before quoting\.\n   ```mermaid\n   flowchart LR\n {5}A --> B\n   ```/);
});

test('speech after a pause joins the last line unless someone else was chosen', () => {
  const line = { text: 'so about our data', endedAt: 10000 };
  assert.equal(continuesTurn(line, 14000, 6000), true);
  assert.equal(continuesTurn(line, 17000, 6000), false);
  assert.equal(continuesTurn(line, 11000, 6000, '', 10500), false);
  // Text that arrives late for words spoken before the switch still belongs to the line.
  assert.equal(continuesTurn(line, 10200, 6000, '', 10500), true);
  assert.equal(continuesTurn(undefined, 11000, 6000), false);
});

test('a joined line is a question if any sentence in it is', () => {
  assert.equal(turnRaisesQuestion(['we use the cloud', 'how do you secure it'], 'views'), true);
  assert.equal(turnRaisesQuestion(['we use the cloud'], 'views'), false);
});

test('a pointer lead of a few words is split off to be shown in bold', () => {
  assert.deepEqual(splitLead('Cost estimate: we share a model.'), ['Cost estimate:', ' we share a model.']);
  assert.deepEqual(splitLead('kube-apiserver'), ['', 'kube-apiserver']);
  assert.deepEqual(splitLead('There are three things to know here: cost'), ['', 'There are three things to know here: cost']);
  assert.deepEqual(parseAnswer('- **Cost estimate:** we share it.').points, ['Cost estimate: we share it.']);
});

test('a comparison is read as a table, and the main points are listed from its rows', () => {
  const answer = parseAnswer('| Basis | A | B |\n|---|:---:|---|\n| **Type** | spec | runtime |\n| Platforms | many | many |\nCHECK: no');
  assert.deepEqual(answer.table, [['Basis', 'A', 'B'], ['Type', 'spec', 'runtime'], ['Platforms', 'many', 'many']]);
  assert.deepEqual(mainPoints(answer), ['Type', 'Platforms']);
  assert.match(chatText({ question: 'Q', answer }), /Points: Type, Platforms\n\| Basis \| A \| B \|/);
  assert.equal(isUsable('| Basis | A | B |\n|---|---|---|\n'), false);
  assert.equal(isUsable('| Basis | A | B |\n|---|---|---|\n| Type | spec | runtime |'), true);
});

test('the explanation sits below the table and adds no main points', () => {
  const answer = parseAnswer('| Basis | A | B |\n|---|---|---|\n| Type | spec | runtime |\n| Use | share | run |\n- Practical choice: target the runtime.');
  assert.deepEqual(mainPoints(answer), ['Type', 'Use']);
  assert.match(chatText({ question: 'Q', answer }), /\| Use \| share \| run \|\n- Practical choice/);
});

test('the main points are the pointer leads', () => {
  const answer = parseAnswer('- Framework scope: legacy.\n# More\n- Code sharing: shared.');
  assert.deepEqual(mainPoints(answer), ['Framework scope', 'Code sharing']);
});

test('the bold part is the lead, or the whole of a bare component name', () => {
  assert.equal(boldPart('Code sharing: libraries are shared.'), 'Code sharing:');
  assert.equal(boldPart('API Gateway'), 'API Gateway');
  assert.equal(boldPart('Not clear. Ask them to repeat the question.'), '');
});

test('a misheard .NET Core is put right only where the product is meant', () => {
  assert.equal(fixTerms('what do you mean by .net code'), 'what do you mean by .NET Core');
  assert.equal(fixTerms('What is dot net code?'), 'What is .NET Core?');
  assert.equal(fixTerms('difference between .net standard and .net code'), 'difference between .net standard and .NET Core');
  assert.equal(fixTerms('difference between .net code and .net framework'), 'difference between .NET Core and .net framework');
  assert.equal(fixTerms('how do you review .net code for quality'), 'how do you review .net code for quality');
  assert.equal(fixTerms('explain the .net code you wrote'), 'explain the .net code you wrote');
});

test('the corrected question is shown in place of what was heard', () => {
  const answer = parseAnswer('ASKED: What is SQL indexing?\n- Index purpose: faster reads.');
  assert.equal(answer.asked, 'What is SQL indexing?');
  assert.deepEqual(answer.points, ['Index purpose: faster reads.']);
  assert.match(chatText({ question: 'what is sequel indexing', answer }), /^Q: What is SQL indexing\?/);
});

test('a long answer is explained by table row, or else by pointer', () => {
  const table = parseAnswer('| Basis | A | B |\n|---|---|---|\n| Scope | wide | narrow |\n- Choice: pick A.');
  assert.deepEqual(detailTargets(table), [{ key: 'Scope', about: 'Scope: A - wide; B - narrow' }]);
  const list = parseAnswer('# Parts\n- Cache: keeps copies.');
  assert.deepEqual(detailTargets(list).map((t) => t.key), ['Cache: keeps copies.']);
});

test('an explanation keeps its highlights, and notes carry it as plain text', () => {
  const raw = '- How it works: uses a **container** to build objects.\nCHECK: yes';
  const detail = parseDetail(raw);
  assert.equal(detail.check, true);
  assert.deepEqual(highlightParts(detail.lines[0]), ['How it works: uses a ', 'container', ' to build objects.']);
  const answer = parseAnswer('- Cache: keeps copies.');
  const text = chatText({ question: 'Q', answer, details: { 'Cache: keeps copies.': { raw } } });
  assert.match(text, /Cache:\n  - How it works: uses a container to build objects\./);
});

