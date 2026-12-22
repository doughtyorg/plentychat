import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { configureEmail } from '../email.mjs';
import { openStore } from '../store.mjs';
import { responsePage } from '../survey-email.mjs';

test('OUT-053 a local MIME email selects the first answer and continues the original scoped survey', async () => {
  const origin = 'http://127.0.0.1:4100';
  const delivery = configureEmail({}, true, origin);
  const store = await openStore(':memory:', { username: 'owner', name: 'Support owner' }, false, delivery);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const contact = (name, email, props = {}) => store.contacts.createContact(1, { name, email, metadata: { role: 'User', ...props } });
  const recipient = await contact('Safe recipient', 'safe@example.test');
  await contact('Opted out', 'opt-out@example.test', { unsubscribedFromEmails: true });
  const created = await store.engagement.save(1, 'survey', undefined, {
    title: 'How is setup going?', audience: 'identified', delivery: 'link', page: '/pricing',
    questions: [
      { id: 'rating', label: 'Rate the setup', type: 'rating', rules: [{ operator: 'lte', value: 3, target: 'detail' }] },
      { id: 'high', label: 'What went well?', type: 'short_text', next: 'finish' },
      { id: 'detail', label: 'What needs improvement?', type: 'text' },
    ],
  });
  const survey = await store.engagement.publish(1, created.id, created.revision, true);
  const create = email => store.surveyEmail.draft(workspace, 1, survey.id, { email }, origin);
  await assert.rejects(() => create('opt-out@example.test'), { status: 422 });
  const invite = await create('safe@example.test');
  const output = await delivery.deliverSurvey(invite.job);
  await store.surveyEmail.complete(1, survey.id, invite.id, output.message);
  const wire = await store.surveyEmail.mail(1, survey.id, invite.id);
  const parsed = await simpleParser(wire);
  assert.equal(parsed.to.value[0].address, 'safe@example.test');
  assert.match(parsed.html, /Rate the setup/);
  assert.equal((parsed.html.match(/<a href=/g) || []).length, 5);
  const token = /\/survey-response\/([\w-]{43})\/1">2<\/a>/.exec(parsed.html)[1];
  const before = await store.surveyEmail.read(token);
  assert.equal(before.viewer.contactId, recipient);
  assert.equal(before.viewer.page, '/pricing');
  assert.match(responsePage(token, before, 1), /Your email answer · <strong>2<\/strong>/);
  assert.equal((await store.engagement.report(1, survey.id)).participants, 0);
  const respond = (data, clock) => store.surveyEmail.answer(token, new URLSearchParams(data), clock);
  const next = await respond({ question: 'rating', choice: '1' });
  assert.equal(next.state.question.id, 'detail');
  assert.equal((await respond({ question: 'rating', choice: '4' })).state.question.id, 'detail');
  assert.equal((await respond({ question: 'detail', answer: 'Show the size before saving.' })).state.complete, true);
  assert.deepEqual((await (await store.engagement.report(1, survey.id)).responses[0]).progress.answers,
    { rating: 2, detail: 'Show the size before saving.' });
  await assert.rejects(() => store.surveyEmail.read(token, Date.now() + 8 * 86_400_000), { status: 404 });
  const other = await store.accounts.createWorkspace('Other support', 1);
  await assert.rejects(() => store.surveyEmail.mail(other.id, survey.id, invite.id), { status: 404 });
});
