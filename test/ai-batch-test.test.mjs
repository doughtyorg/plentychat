import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configureAiProviders } from '../ai-providers.mjs';
import { reviewSummary, runBatch } from '../public/ai-batch.js';
import { openStore } from '../store.mjs';

async function fixture() {
  return openStore(':memory:', { username: 'admin' }, true, {}, undefined, undefined, null, null, [], undefined, {},
    configureAiProviders({}, true));
}

test('batch suggestions favor recurring customer questions without notes, replies, identifiers or other workspaces', async () => {
  const store = await fixture();
  const other = await store.accounts.createWorkspace('Other store', 1);
  const start = (message, id = 1) => store.startChat(id, { name: 'Test Visitor', email: 'guest@example.test', message });
  const { token, conversation } = await start('Hi');
  await store.replyInWidget(1, token, 'Hey! When are beans roasted?\nContact me at guest@example.test');
  await store.replyInWidget(1, token, 'Can I add a second label?');
  await store.addReply(1, conversation.id, 1, 'agent', 'Which teammate is handling this?');
  await store.addReply(1, conversation.id, 1, 'note', 'Should we issue the refund?');
  await start('When are beans roasted??');
  await start('Can I upgrade my plan?');
  await start('Can you change the delivery for order #AA-123?');
  await start('Can you write to guest@example.test?');
  await start('Do you have a discount for Test Visitor?');
  await start('Can you send a replacement for secret-product?');
  await start('Thank you!\nOn Monday a teammate wrote:\nIs this quoted text?');
  await start('Do you accept orders in Italy?', other.id);
  await store.conversationRedaction.save(1, 1, {
    cards: false, socialSecurity: false, rules: [{ name: 'Product', value: 'secret-product', type: 'literal', enabled: true }],
  });

  const questions = await store.aiTestQuestions(1);
  assert.equal(questions.length, 10);
  assert.deepEqual(questions.filter(q => q.source === 'Inbox'), [
    { question: 'When are beans roasted?', source: 'Inbox' },
    { question: 'Can I upgrade my plan?', source: 'Inbox' },
  ]);
  assert.deepEqual((await store.aiTestQuestions(other)).filter(q => q.source === 'Inbox'),
    [{ question: 'Do you accept orders in Italy?', source: 'Inbox' }]);
  assert.deepEqual(await store.aiTestQuestions(1), questions);
  assert.deepEqual((await store.aiAgents.summary(1)).recentRuns, []);
});

test('batch suggestions skip greetings, follow-ups, threads a teammate started and near duplicates', async () => {
  const store = await fixture();
  const start = message => store.startChat(1, { name: 'Pat Example', email: 'pat@example.test', message });
  await start('Good afternoon! I hope you are well. Do you ship coffee to Canada?');
  await start('Do you ship coffee to Canada at all?');
  await start('Following up on my last message, any updates?');
  await start('Yes, that works for me.');
  await start('What is this??');
  const { conversation } = await start('Can I change the grind on an order?');
  await store.addReply(1, conversation.id, 1, 'agent', 'Yes, before it ships.');
  const outbound = await store.startChat(1, { name: 'Sam Example', email: 'sam@example.test', message: 'placeholder' });
  await store.addReply(1, outbound.conversation.id, 1, 'agent', 'Welcome aboard!');
  const inbox = (await store.aiTestQuestions(1)).filter(q => q.source === 'Inbox').map(q => q.question);
  // The most recent of two near-identical questions is kept.
  assert.equal(inbox.length, 2);
  assert.ok(inbox.includes('Can I change the grind on an order?'));
  assert.match(inbox.find(q => q.includes('Canada')), /^Do you ship coffee to Canada(?: at all)?\?$/);
});

test('batch suggestions use enabled Q&A, starter questions and eligible articles, with samples in a new workspace', async () => {
  const store = await fixture();
  assert.equal((await store.aiTestQuestions(1)).filter(q => q.source === 'Sample').length, 10);
  const agent = await store.aiAgents.getAgent(1);
  await store.aiAgents.saveAgent(1, 1, { ...agent, starterQuestions: ['Can I buy a sample?', 'Where can I find my invoice?'] });
  const { source } = await store.aiKnowledge.createQaSource(1, 1, {
    question: 'Can I buy a sample?', answer: 'Choose Sample from the product page.',
  });
  const centerId = (await (await store.knowledge.catalog(1)).centers[0]).id;
  const article = {
    kind: 'public', locale: 'en', title: 'How to track your package', body: 'Open the shipment.',
    action: 'publish', placements: [{ centerId, collectionId: null }],
  };
  await store.knowledge.saveArticle(1, 1, undefined, article);
  await store.knowledge.saveArticle(1, 1, undefined, { ...article, title: 'Member benefits', audience: 'signed-in' });
  await store.knowledge.saveArticle(1, 1, undefined, { kind: 'internal', title: 'Private procedures', body: 'For staff.' });
  const suggested = async () => (await store.aiTestQuestions(1)).filter(q => q.source !== 'Sample');
  assert.deepEqual(await suggested(), [
    { question: 'Can I buy a sample?', source: 'Q&A' },
    { question: 'Where can I find my invoice?', source: 'Starter' },
    { question: 'How do I track my package?', source: 'Help Center' },
  ]);
  const { source: help } = await store.aiKnowledge.syncHelpCenter(1, 1);
  // The agent's article index lists public, published titles only.
  const index = async () => (await store.aiKnowledge.catalog(await store.aiAgents.getAgent(1))).map(item => item.title);
  assert.deepEqual(await index(), ['How to track your package']);
  assert.match((await store.aiKnowledge.catalog(await store.aiAgents.getAgent(1)))[0].url, /^\/help\//);
  await store.aiKnowledge.toggleSource(1, 1, help.id, false);
  assert.deepEqual(await index(), []);
  await store.aiKnowledge.toggleSource(1, 1, source.id, false);
  assert.deepEqual((await suggested()).map(q => q.source), ['Starter', 'Starter']);
});

test('batch runs one question at a time and keeps errors and unreviewed answers out of the score', async () => {
  const items = ['one', 'two', 'three', 'four'].map(question => ({ question }));
  const calls = [];
  const controller = new AbortController();
  await runBatch(items, async (question, signal) => {
    assert.equal(signal, controller.signal);
    calls.push(question);
    if (question === 'two') throw Object.assign(new Error('Provider busy'), { status: 503 });
    return { answer: 'Reply to ' + question };
  }, controller.signal, () => {});
  assert.deepEqual(calls, ['one', 'two', 'three', 'four']);
  assert.equal(items[1].error, 'Provider busy');
  assert.equal(items[2].result.answer, 'Reply to three');
  assert.doesNotMatch(reviewSummary(items), /%/);
  items[0].rating = 'accurate';
  assert.match(reviewSummary(items), /100%/);
  items[2].rating = 'needs-work';
  assert.match(reviewSummary(items), /2 reviewed · 1 accurate \(50%\) · 1 needs work/);
});

test('stop discards a late answer and prevents additional requests, including on a settings conflict', async () => {
  for (const abort of [true, false]) {
    const controller = new AbortController();
    const items = ['one', 'two', 'three'].map(question => ({ question }));
    const calls = [];
    await runBatch(items, async question => {
      calls.push(question);
      if (question === 'two') {
        if (!abort) throw Object.assign(new Error('Settings changed'), { status: 412 });
        controller.abort();
      }
      return { answer: question };
    }, controller.signal, () => {});
    assert.deepEqual(calls, ['one', 'two']);
    assert.equal(items[0].result.answer, 'one');
    assert.equal(items[1].result, undefined);
    assert.equal(items[1].status, abort ? 'Stopped' : 'Error');
    assert.equal(items[2].status, 'Stopped');
  }
});
