// npm run measure — times ten sample questions against a running server (npm start).
// Uses real API credit. Options through env: BASE, PRIMARY, FALLBACK, LENGTH.
const base = process.env.BASE || 'http://127.0.0.1:3000';
const settings = {
  primary: process.env.PRIMARY || 'google',
  fallback: process.env.FALLBACK || 'claude',
  length: process.env.LENGTH || 'standard',
  timeout: 2.5
};
const questions = [
  'How do you protect our data once it is in your systems?',
  'What happens if there is a breach?',
  'Do you use multi factor authentication for admin access?',
  'Are you ISO 27001 certified for this service?',
  'Please share your views on our cloud migration plan.',
  'How much would a penetration test cost for a mid sized web application?',
  'How long does a typical ERP implementation take?',
  'What do you think about building this in house versus buying?',
  'How should we price a new subscription product?',
  'Can you walk us through how you handle employee onboarding?'
];

const rows = [];
for (const question of questions) {
  const started = performance.now();
  const secs = () => (performance.now() - started) / 1000;
  const res = await fetch(`${base}/api/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question, recent: [], settings })
  });
  let buffer = '';
  let text = '';
  let first = null;
  let outcome = 'cut off';
  const decoder = new TextDecoder();
  for await (const bytes of res.body) {
    buffer += decoder.decode(bytes, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop();
    for (const block of blocks) {
      const [, event, data] = block.match(/^event: (.*)\ndata: (.*)$/);
      const d = JSON.parse(data);
      if (event === 'chunk') {
        text += d.text;
        if (first === null) first = secs();
      } else if (event === 'reset') {
        text = '';
        first = null;
      } else if (event === 'done') outcome = d.provider + (d.fallback ? ' (fallback)' : '');
      else if (event === 'failed') outcome = d.message;
    }
  }
  rows.push({ question: question.slice(0, 48), 'first words s': first?.toFixed(2) ?? '-', 'full answer s': secs().toFixed(2), model: outcome });
}
console.table(rows);
