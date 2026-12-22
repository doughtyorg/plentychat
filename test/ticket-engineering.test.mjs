import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('API-009 creates a separate issue and propagates only the configured state to linked operational tickets', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const { tickets } = store;
  const support = await tickets.saveType(1, { name: 'Delivery support', category: 'customer', states: [
    { key: 'received', label: 'Received', group: 'open' },
    { key: 'checked', label: 'Fixed and verified', group: 'closed' },
  ] });
  const office = await tickets.saveType(1, { name: 'Fulfillment', category: 'back_office' });
  const tracker = await tickets.saveType(1, { name: 'Engineering issue', category: 'tracker', fields: [
    { key: 'component', label: 'Component', kind: 'text', required: true },
  ] });
  const otherWorkspace = await store.accounts.createWorkspace('Separate engineering', 1);
  const unrelatedType = await tickets.saveType(otherWorkspace.id, { name: 'Separate tracker', category: 'tracker' });
  const otherIssue = (await tickets.create(otherWorkspace.id, 1, { typeId: unrelatedType.id, title: 'Private issue' })).ticket;
  const started = await store.startChat(1, { name: 'Customer', email: 'customer@example.test', message: 'Delivery cannot be booked' });
  const first = (await tickets.create(1, 1, { typeId: support.id, title: 'Booking report', conversationId: started.conversation.id })).ticket;
  const second = (await tickets.create(1, 1, { typeId: office.id, title: 'Other account booking' })).ticket;
  const unrelated = (await tickets.create(1, 1, { typeId: office.id, title: 'Unrelated support' })).ticket;
  const read = id => tickets.detail(1, id);
  const write = (ticket, input) => tickets.changeEngineeringLink(1, 1, ticket.id, { revision: ticket.revision, ...input });
  await assert.rejects(() => write(first, { action: 'link', issueId: otherIssue.id }), { status: 404 });
  await assert.rejects(() => write(first, { action: 'create', issue: { typeId: tracker.id, title: 'Booking error' } }), { status: 400 });
  assert.deepEqual(await tickets.list(1, { category: 'tracker' }), []);
  const linked = await write(first, { action: 'create', issue: { typeId: tracker.id, title: 'Booking error', values: { component: 'Calendar' } } });
  const id = linked.engineeringIssue.id;
  assert.deepEqual((await read(id)).operationalTickets.map(row => row.id), [first.id]);
  assert.equal((await read(id)).ticket.contactId, null);
  assert.equal((await read(id)).ticket.conversationId, null);
  assert.equal((await read(id)).ticket.visibility, 'internal');
  await assert.rejects(() => write(first, { action: 'create', issue: { typeId: tracker.id, title: 'Duplicate' } }), { status: 412 });
  await assert.rejects(() => write(linked.ticket, { action: 'configure', mapping: { resolved: 'unavailable' } }), { status: 400 });
  await write(linked.ticket, { action: 'configure', mapping: { resolved: 'checked' } });
  await write(second, { action: 'link', issueId: id });
  const edit = async state => tickets.edit(1, 1, id, { revision: (await read(id)).ticket.revision, state });
  await edit('in_progress');
  assert.equal((await read(first.id)).ticket.state, 'received');
  assert.deepEqual((await edit('resolved')).operationalTickets.map(row => row.stateLabel), ['Fixed and verified', 'Submitted']);
  assert.equal((await read(unrelated.id)).ticket.state, 'submitted');
  assert.match((await read(first.id)).history[0].detail, /via engineering issue/);
  const customer = await (await store.widgetSession(1, started.token)).thread;
  assert.equal(customer.tickets[0].state, 'Fixed and verified');
  assert.doesNotMatch(JSON.stringify(customer), /Booking error|engineering issue|Calendar/);
  await write((await read(first.id)).ticket, { action: 'unlink' });
  assert.equal((await read(first.id)).engineeringIssue, undefined);
  assert.deepEqual((await read(id)).operationalTickets.map(row => row.id), [second.id]);
});

test('API-009 a state change preserves unfilled internal attributes on a customer-submitted ticket', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const { tickets } = store;
  const intake = await tickets.saveType(1, { name: 'Customer intake', category: 'customer', selfServe: true, fields: [
    { key: 'order', label: 'Order', kind: 'text', customer: true, required: true },
    { key: 'triage', label: 'Triage notes', kind: 'text', customer: false, required: true },
  ] });
  const tracker = await tickets.saveType(1, { name: 'Issue Tracker', category: 'tracker' });
  const contact = await store.contacts.createContact(1, { name: 'Submitter', email: 'submitter@example.test' });
  const { id } = await tickets.createMessengerTicket(1, contact, { typeId: intake.id, title: 'Missing order', values: { order: '123A' } });
  const issue = (await tickets.create(1, 1, { typeId: tracker.id, title: 'Order pagination stops early' })).ticket;
  const linked = await tickets.changeEngineeringLink(1, 1, id, { revision: (await tickets.detail(1, id)).ticket.revision, action: 'link', issueId: issue.id });
  await tickets.changeEngineeringLink(1, 1, id, { revision: linked.ticket.revision, action: 'configure', mapping: { resolved: 'resolved' } });
  await tickets.edit(1, 1, issue.id, { revision: issue.revision, state: 'resolved' });
  const updated = (await tickets.detail(1, id)).ticket;
  assert.equal(updated.state, 'resolved');
  assert.deepEqual(updated.values, { order: '123A' });
});
