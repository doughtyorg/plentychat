import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

test('structured tickets preserve conversation context and isolate customer-facing data', { timeout: 15000 }, async t => {
  const app = spawn(process.execPath, ['server.mjs'], { env: { ...process.env,
    HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:', SUPPORT_ORIGIN: '', WIDGET_ALLOWED_ORIGINS: '',
    SUPPORT_USER: 'ticket-owner', SUPPORT_PASSWORD: 'fixture-password',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    }
  });
  const base = await new Promise((resolve, reject) => {
    let errors = '';
    app.stderr.on('data', data => { errors += data; });
    app.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    app.once('error', reject);
    app.once('exit', () => reject(new Error(errors)));
  });
  const owner = 'Basic ' + Buffer.from('ticket-owner:fixture-password').toString('base64');
  async function call(path, { method = 'GET', data, authorization = owner, status = 200 } = {}) {
    const headers = { Origin: base, Authorization: authorization };
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: data && JSON.stringify(data) });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }
  const api = path => '/api/workspaces/1' + path;
  const createType = data => call(api('/ticket-types'), { method: 'POST', status: 201, data });
  const create = (data, status = 201) => call(api('/tickets'), { method: 'POST', status, data });
  const save = (ticket, data, status = 200) => call(api('/tickets/' + ticket.id), {
    method: 'PATCH', status, data: { revision: ticket.revision, ...data },
  });
  const thread = authorization => call('/api/widget/thread', { authorization });
  const newThread = async (name, email) => {
    const response = await call('/api/widget/start', {
      method: 'POST', status: 201, data: { name, email, message: 'Parcel damaged in transit' }, authorization: '',
    });
    const inbox = await call(api('/inbox'));
    const conversation = inbox.conversations.find(item => item.name === name);
    assert.ok(conversation);
    return { id: conversation.id, authorization: 'Bearer ' + response.token };
  };

  const states = [
    { key: 'received', label: 'Received', group: 'open' },
    { key: 'checking', label: 'Checking refund', group: 'open' },
    { key: 'needs_receipt', label: 'Waiting for receipt', group: 'waiting', onReply: 'checking' },
    { key: 'refunded', label: 'Refunded', group: 'closed' },
  ];
  const sharedField = { key: 'customer_name', label: 'Customer name', kind: 'text', customer: true, prefill: 'contact_name', required: true };
  const refund = await createType({ name: 'Refund request', category: 'customer', states, fields: [
    sharedField,
    { key: 'issue', label: 'Issue type', kind: 'select', options: ['Delivery', 'Billing'], customer: true, required: true },
    { key: 'carrier', label: 'Carrier', kind: 'text', required: true, condition: { field: 'issue', value: 'Delivery' } },
    { key: 'internal_reason', label: 'Internal reason', kind: 'text' },
  ] });
  const fulfillment = await createType({ name: 'Fulfillment task', category: 'back_office', fields: [
    { key: 'warehouse', label: 'Warehouse', kind: 'text', required: true, customer: true },
  ] });
  const billing = await createType({ name: 'Billing task', category: 'back_office', fields: [
    { key: 'amount', label: 'Amount to refund', kind: 'number', required: true },
  ] });
  const incident = await createType({ name: 'Outage', category: 'tracker' });
  assert.equal(fulfillment.fields[0].customer, false);
  assert.deepEqual((await call(api('/ticket-types'))).types.map(type => type.category), ['back_office', 'back_office', 'tracker', 'customer']);

  const alice = await newThread('Alice Shipley', 'alice@example.test');
  const bob = await newThread('Bob Costa', 'bob@example.test');
  const prefill = await call(api('/tickets/prefill?type=' + refund.id + '&conversation=' + alice.id));
  assert.equal(prefill.values.customer_name, 'Alice Shipley');
  assert.equal(prefill.source.id, alice.id);
  assert.match(prefill.title, /Parcel damaged/);
  const seeded = { typeId: refund.id, conversationId: alice.id };
  assert.match((await create({ ...seeded, values: { issue: 'Delivery' } }, 400)).error, /Carrier/);
  const outage = (await create({ typeId: incident.id, title: 'Carrier outage' })).ticket;
  const converted = await create({ ...seeded, trackerId: outage.id,
    values: { customer_name: 'A. Shipley', issue: 'Delivery', carrier: 'Carrier A', internal_reason: 'Private refund review' },
  });
  let { ticket } = converted;
  assert.equal(converted.source.id, alice.id);
  assert.equal(converted.history[0].detail, 'Created from conversation #' + alice.id);
  assert.equal(ticket.values.customer_name, 'A. Shipley');
  assert.equal(ticket.state, 'received');
  assert.equal(ticket.visibility, 'shared');
  assert.equal(ticket.values.carrier, 'Carrier A');

  const workOne = (await create({ typeId: billing.id, conversationId: alice.id, title: 'Check billing', values: { amount: 30 } })).ticket;
  const workTwo = (await create({ typeId: fulfillment.id, conversationId: alice.id, title: 'Check dispatch', values: { warehouse: 'Central' } })).ticket;
  assert.equal(workOne.visibility, 'internal');
  assert.equal(workTwo.visibility, 'internal');
  assert.equal((await save(workTwo, { state: 'resolved' })).ticket.stateGroup, 'closed');
  assert.equal((await call(api('/tickets/' + workOne.id))).ticket.stateGroup, 'open');
  await call(api('/tickets/' + workTwo.id + '/notes'), { method: 'POST', status: 201, data: { body: 'Private stock check' } });

  const bobReport = await create({ typeId: refund.id, conversationId: bob.id, trackerId: outage.id, values: { issue: 'Billing' } });
  assert.equal((await call(api('/tickets/' + outage.id))).ticket.linkedReports, 2);
  const reports = (await call(api('/tickets?tracker=' + outage.id))).tickets;
  assert.deepEqual(new Set(reports.map(item => item.conversationId)), new Set([alice.id, bob.id]));

  ticket = (await save(ticket, { state: 'needs_receipt', values: { ...ticket.values, issue: 'Billing' } })).ticket;
  assert.equal(ticket.stateGroup, 'waiting');
  assert.equal(Object.hasOwn(ticket.values, 'carrier'), false);
  const visitor = await thread(alice.authorization);
  assert.deepEqual(visitor.tickets.map(item => item.id), [ticket.id]);
  assert.deepEqual(visitor.tickets[0].fields, [{ label: 'Customer name', value: 'A. Shipley' }, { label: 'Issue type', value: 'Billing' }]);
  assert.doesNotMatch(JSON.stringify(visitor), /Private|warehouse|Carrier A|Check billing|Check dispatch/);
  assert.deepEqual((await thread(bob.authorization)).tickets.map(item => item.id), [bobReport.ticket.id]);
  assert.equal(visitor.tickets[0].state, 'Waiting for receipt');

  const replied = await call('/api/widget/thread', { authorization: alice.authorization, method: 'POST', status: 201, data: { message: 'I have the receipt' } });
  assert.equal(replied.tickets[0].state, 'Checking refund');
  await save(ticket, { state: 'refunded' }, 412);
  const working = await call(api('/tickets/' + ticket.id));
  assert.equal(working.history[0].kind, 'customer_reply');
  ticket = (await save(working.ticket, { state: 'refunded' })).ticket;
  assert.equal(ticket.stateGroup, 'closed');
  assert.equal((await thread(alice.authorization)).status, 'open');

  const queue = (await call(api('/tickets?type=' + refund.id + '&group=closed'))).tickets;
  assert.deepEqual(queue.map(item => item.id), [ticket.id]);
  assert.equal((await call(api('/tickets?q=%23' + ticket.id))).tickets[0].id, ticket.id);
  assert.equal((await call(api('/tickets?q=damaged'))).tickets.length, 2);
  assert.deepEqual(new Set((await call(api('/tickets?conversation=' + alice.id))).tickets.map(item => item.id)), new Set([ticket.id, workOne.id, workTwo.id]));

  const replacement = await createType({ name: 'Retail refund', category: 'customer', fields: [
    sharedField, { key: 'internal_reason', label: 'Public reason', kind: 'text', customer: true },
  ] });
  const changed = await save(ticket, { typeId: replacement.id });
  assert.equal(changed.ticket.values.customer_name, 'A. Shipley');
  assert.equal(Object.hasOwn(changed.ticket.values, 'internal_reason'), false);
  assert.ok(changed.history.some(item => item.kind === 'type'));
  assert.doesNotMatch(JSON.stringify(await thread(alice.authorization)), /Private refund review/);
  await save(changed.ticket, { typeId: fulfillment.id }, 400);
  const makeTeam = name => call(api('/inbox-teams'), { method: 'POST', data: { name, members: [] }, status: 201 });
  const firstTeam = await makeTeam('First line');
  const secondTeam = await makeTeam('Refund specialists');
  const assigned = (await save(changed.ticket, { teamId: firstTeam.id })).ticket;
  await new Promise(resolve => setTimeout(resolve, 10));
  const transferred = (await save(assigned, { teamId: secondTeam.id, state: 'resolved' })).ticket;
  assert.equal(transferred.teamId, secondTeam.id);
  const { intervals } = await call(api('/tickets/' + transferred.id + '/lifecycle'));
  assert.deepEqual(intervals.filter(item => item.team).map(item => item.team), ['First line', 'Refund specialists']);
  assert.ok(intervals.at(-2).elapsedMs >= 10);
  assert.equal(intervals.at(-2).endedAt, intervals.at(-1).startedAt);
  assert.equal(intervals.at(-1).endedAt, null);
  const report = await call(api('/tickets/report?days=7'));
  assert.equal(report.created, 5);
  assert.ok(report.resolved >= 2);

  const formType = await createType({ name: 'Refund form', category: 'customer', fields: [
    { key: 'reason', label: 'Refund reason', kind: 'text', customer: true, required: true },
    { key: 'internal', label: 'Internal cost center', kind: 'text', required: true },
  ] });
  const form = await call(api('/tickets/forms'), { method: 'POST', status: 201, data: { conversationId: alice.id, typeId: formType.id } });
  const cards = (await thread(alice.authorization)).ticketForms;
  assert.deepEqual(cards.map(card => card.id), [form.id]);
  assert.deepEqual(cards[0].fields.map(field => field.key), ['reason']);
  assert.equal((await thread(bob.authorization)).ticketForms, undefined);
  const submit = (authorization, values, status = 201) => call('/api/widget/ticket-forms/' + form.id, {
    authorization, method: 'POST', status, data: { values },
  });
  await submit(bob.authorization, { reason: 'Different customer' }, 404);
  await submit(alice.authorization, {}, 400);
  const submission = await submit(alice.authorization, { reason: 'Received a different item', internal: 'Injected internal data' });
  assert.deepEqual(await submit(alice.authorization, { reason: 'Duplicate' }), submission);
  const result = await call(api('/tickets/' + submission.ticketId));
  assert.deepEqual(result.ticket.values, { reason: 'Received a different item' });
  assert.match(result.history[0].detail, /Form submitted/);
  const third = await newThread('Cameron Garcia', 'cameron@example.test');
  const thirdReport = (await create({ typeId: refund.id, conversationId: third.id, trackerId: outage.id, values: { issue: 'Billing' } })).ticket;
  await save(outage, { state: 'resolved' });
  const path = api('/tickets/' + outage.id + '/tracker-updates');
  const message = 'The carrier outage is resolved.';
  const bulk = { ids: [transferred.id, bobReport.ticket.id], group: 'closed', message, requestId: 'tracker-update-18' };
  const sent = await call(path, { method: 'POST', data: bulk });
  assert.deepEqual(sent, { updated: 1, delivered: 2 });
  assert.deepEqual(await call(path, { method: 'POST', data: bulk }), sent);
  await call(path, { method: 'POST', data: { ...bulk, ids: [thirdReport.id] }, status: 409 });
  for (const selected of [alice, bob]) {
    const messages = (await thread(selected.authorization)).messages;
    assert.equal(messages.filter(item => item.body === message).length, 1);
  }
  const thirdThread = await thread(third.authorization);
  assert.equal(thirdThread.tickets[0].state, 'Received');
  assert.equal(thirdThread.messages.some(item => item.body === message), false);
  const other = await call('/api/workspaces', { method: 'POST', data: { name: 'Other tickets' }, status: 201 });
  await call('/api/workspaces/' + other.id + '/tickets/' + ticket.id, { status: 404 });

  const today = new Date().toISOString().slice(0, 10);
  const exportDataset = (dataset, columns, filters, mode = 'preview', additional = {}, path = api('/reports/dataset'), status = 200) =>
    call(path, { method: 'POST', status, data: { dataset, columns, filters, mode, from: today, to: today, ...additional } });
  const catalog = await call(api('/reports/dataset'));
  assert.equal(catalog.datasets.tickets.columns.stateLabel, 'State');
  const ticketFields = ['title', 'id', 'stateLabel'];
  const ticketFilters = { type: String(incident.id), status: 'closed' };
  const ticketPreview = await exportDataset('tickets', ticketFields, ticketFilters);
  assert.deepEqual(ticketPreview, { columns: ['Title', 'Ticket ID', 'State'], rows: [['Carrier outage', outage.id, 'Resolved']], total: 1 });
  const ticketCsv = await exportDataset('tickets', ticketFields, ticketFilters, 'download');
  assert.equal(ticketCsv.csv, '"Title","Ticket ID","State"\r\n"Carrier outage","' + outage.id + '","Resolved"');
  const conversationFields = ['id', 'contact', 'channel'];
  const conversations = await exportDataset('conversations', conversationFields, { channel: 'chat' });
  assert.deepEqual(conversations.columns, ['Conversation ID', 'Contact', 'Channel']);
  assert.equal(conversations.total, 3);
  assert.deepEqual(new Set(conversations.rows.map(([id, contact, channel]) => [id, contact, channel].join('|'))),
    new Set([alice.id + '|Alice Shipley|Messenger', bob.id + '|Bob Costa|Messenger', third.id + '|Cameron Garcia|Messenger']));
  const conversationCsv = await exportDataset('conversations', conversationFields, { channel: 'chat' }, 'download');
  assert.match(conversationCsv.csv, /"Conversation ID","Contact","Channel"/);
  assert.match(conversationCsv.csv, /"Alice Shipley","Messenger"/);
  const historical = await exportDataset('conversations', conversationFields, {}, 'preview', { from: '2000-01-01', to: '2000-01-01' });
  assert.equal(historical.total, 0);
  const isolated = await exportDataset('tickets', ticketFields, {}, 'preview', {}, '/api/workspaces/' + other.id + '/reports/dataset');
  assert.equal(isolated.total, 0);
  await exportDataset('tickets', ['privateField'], {}, 'preview', {}, undefined, 400);

  const requestType = await createType({ name: 'Parts request', category: 'customer', selfServe: true, fields: [
    { key: 'reason', label: 'Request reason', kind: 'text', required: true, customer: true },
    { key: 'cost', label: 'Internal cost', kind: 'number', required: true },
  ] });
  const guestSpace = await call('/api/widget/tickets', { authorization: '' });
  assert.deepEqual(guestSpace.types.map(type => [type.name, type.fields.map(field => field.key)]), [['Parts request', ['reason']]]);
  const guest = { name: 'Dana Young', email: 'dana@example.test', typeId: requestType.id, title: 'Missing part', values: { reason: 'Replacement needed', cost: 1 } };
  await call('/api/widget/tickets', { authorization: '', method: 'POST', data: { ...guest, typeId: refund.id }, status: 404 });
  await call('/api/widget/tickets', { authorization: '', method: 'POST', data: { ...guest, values: {} }, status: 400 });
  const standalone = await call('/api/widget/tickets', { authorization: '', method: 'POST', data: guest, status: 201 });
  assert.ok(standalone.token);
  const guestAuthorization = 'Bearer ' + standalone.token;
  assert.equal(await thread(guestAuthorization), null);
  assert.deepEqual(standalone.ticket.fields, [{ label: 'Request reason', value: 'Replacement needed' }]);
  const agentView = await call(api('/tickets/' + standalone.ticket.id));
  assert.equal(agentView.ticket.conversationId, null);
  assert.equal(agentView.contact.name, 'Dana Young');
  assert.equal(agentView.ticket.values.cost, undefined);
  await save(agentView.ticket, { state: 'in_progress', values: { ...agentView.ticket.values, cost: 17 } });
  const personalTickets = (await call('/api/widget/tickets', { authorization: guestAuthorization })).tickets;
  assert.deepEqual(personalTickets.map(ticket => [ticket.id, ticket.state]), [[standalone.ticket.id, 'In progress']]);
  assert.doesNotMatch(JSON.stringify(personalTickets), /Internal cost/);
  const otherVisitor = (await call('/api/widget/tickets', { authorization: alice.authorization })).tickets;
  assert.equal(otherVisitor.some(ticket => ticket.id === standalone.ticket.id), false);
  const startedLater = await call('/api/widget/start', { authorization: guestAuthorization, method: 'POST', status: 201,
    data: { name: 'Dana Young', email: 'dana@example.test', message: 'I have a question about a ticket' },
  });
  assert.equal(startedLater.token, standalone.token);
  assert.equal((await call('/api/widget/tickets', { authorization: guestAuthorization })).tickets[0].id, standalone.ticket.id);
});
