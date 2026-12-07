import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSummary, hasContent, actionText, summaryText, emailText } from '../public/summary-logic.js';

const NL = String.fromCharCode(10);
const reply = [
  '- Summary: The client asked about data protection and breach response.',
  '- Summary: They also raised multi-factor authentication.',
  '- Decision: none',
  '- Action: Send the security whitepaper | you | by Friday',
  '- Action: Confirm the MFA options | unknown | not stated',
  '- Follow-up: Which regions must data stay in?',
  'EMAIL:',
  'Subject: Thanks for today',
  '',
  'Hi Sam,',
  'Thank you for your time.',
  '- Send the whitepaper [confirm date]',
  '[Your name]'
].join(NL);

test('the reply is split into summary, actions, follow-ups and an email', () => {
  const s = parseSummary(reply);
  assert.equal(s.summary.length, 2);
  assert.deepEqual(s.decisions, []);
  assert.deepEqual(s.actions[0], { what: 'Send the security whitepaper', who: 'you', when: 'by Friday' });
  assert.deepEqual(s.actions[1], { what: 'Confirm the MFA options', who: '', when: '' });
  assert.equal(s.followUps[0], 'Which regions must data stay in?');
  assert.equal(s.subject, 'Thanks for today');
  assert.ok(s.body.startsWith('Hi Sam,'));
  assert.ok(s.body.includes('- Send the whitepaper [confirm date]'));
  assert.equal(hasContent(s), true);
});

test('a half-written reply still parses, and an empty one has no content', () => {
  const partial = parseSummary('- Summary: First part.' + NL + '- Action: Send the');
  assert.equal(partial.summary.length, 1);
  assert.equal(partial.body, '');
  assert.equal(hasContent(parseSummary('')), false);
});

test('copy text lists actions as tick boxes and keeps the email whole', () => {
  const s = parseSummary(reply);
  assert.equal(actionText(s.actions[0]), 'Send the security whitepaper (who: you, when: by Friday)');
  const text = summaryText(s, 'Acme review');
  assert.ok(text.startsWith('Acme review'));
  assert.ok(text.includes('- [ ] Confirm the MFA options'));
  assert.ok(emailText(s).startsWith('Subject: Thanks for today' + NL + NL + 'Hi Sam,'));
});
