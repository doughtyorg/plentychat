import { openTicketEngineering } from './ticket-engineering.mjs';
import { workspaceAvatarUrl } from './user-avatars.mjs';
import { mapInOrder } from './in-order.mjs';

const categories = new Set(['customer', 'back_office', 'tracker']);
const fieldKinds = new Set(['text', 'number', 'select', 'checkbox']);
const stateGroups = new Set(['open', 'waiting', 'closed']);
const sources = new Set(['subject', 'contact_name', 'contact_email']);
const keyPattern = /^[a-z][a-z0-9_]{0,39}$/;
const dateNow = () => new Date().toISOString();
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const idValid = id => Number.isSafeInteger(id) && id > 0;
const nameKey = name => name.normalize('NFKC').toLowerCase();
const defaultStates = [
  { key: 'submitted', label: 'Submitted', group: 'open' },
  { key: 'in_progress', label: 'In progress', group: 'open' },
  { key: 'waiting_customer', label: 'Waiting on customer', group: 'waiting', onReply: 'in_progress' },
  { key: 'resolved', label: 'Resolved', group: 'closed' },
];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function bounded(value, label, limit) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > limit) fail(400, label + ' must be between 1 and ' + limit + ' characters.');
  return text;
}

function optionsFor(values) {
  if (!Array.isArray(values) || !values.length || values.length > 30) fail(400, 'Enter 1 to 30 options for a choice field.');
  const options = values.map(value => bounded(value, 'Option', 100));
  if (new Set(options).size !== options.length) fail(400, 'Choice options must be unique.');
  return options;
}

function normalizeFields(input, category) {
  if (!Array.isArray(input) || input.length > 30) fail(400, 'Use up to 30 attributes.');
  const byKey = new Map();
  return input.map(raw => {
    if (!record(raw) || typeof raw.key !== 'string' || !keyPattern.test(raw.key) || byKey.has(raw.key) || !fieldKinds.has(raw.kind))
      fail(400, 'Each attribute needs a unique key and a supported field type.');
    const field = { key: raw.key, label: bounded(raw.label, 'Attribute label', 80), kind: raw.kind,
      required: raw.required === true, customer: category === 'customer' && raw.customer === true };
    if (field.kind === 'select') field.options = optionsFor(raw.options);
    if (raw.prefill) {
      if (field.kind !== 'text' || !sources.has(raw.prefill)) fail(400, 'Only text attributes can use conversation details.');
      field.prefill = raw.prefill;
    }
    if (raw.condition) {
      const previous = byKey.get(raw.condition.field);
      if (previous?.kind !== 'select' || !previous.options.includes(raw.condition.value))
        fail(400, 'A conditional attribute must match an earlier choice attribute and one of its options.');
      if (field.customer && !previous.customer) fail(400, 'A customer attribute cannot depend on an internal attribute.');
      field.condition = { field: previous.key, value: raw.condition.value };
    }
    byKey.set(field.key, field);
    return field;
  });
}

function normalizeStates(input) {
  if (!Array.isArray(input) || input.length < 2 || input.length > 16)
    fail(400, 'Add 2 to 16 ticket states, beginning with an open state.');
  const seen = new Set();
  const states = input.map(item => {
    if (!record(item) || typeof item.key !== 'string' || !keyPattern.test(item.key) || seen.has(item.key) || !stateGroups.has(item.group))
      fail(400, 'Each state needs a unique key and must be open, waiting, or closed.');
    seen.add(item.key);
    const state = { key: item.key, label: bounded(item.label, 'State label', 80), group: item.group };
    if (item.onReply) state.onReply = item.onReply;
    return state;
  });
  if (states[0].group !== 'open' || !states.some(state => state.group === 'closed'))
    fail(400, 'Start with an open state and include a closed state.');
  for (const state of states) {
    if (state.onReply && (state.group !== 'waiting' || !states.some(next => next.key === state.onReply && next.group === 'open')))
      fail(400, 'A customer reply can move a waiting ticket into an open state.');
  }
  return states;
}

function typeInput(input) {
  if (!record(input) || !categories.has(input.category)) fail(400, 'Choose a ticket category.');
  const name = bounded(input.name, 'Type name', 80);
  const { category } = input;
  const states = normalizeStates(input.states ?? defaultStates);
  const fields = normalizeFields(input.fields ?? [], category);
  const selfServe = input.selfServe === true;
  if (selfServe && (category !== 'customer' || !fields.some(field => field.customer)))
    fail(400, 'Messenger submission requires a customer ticket type with at least one customer attribute.');
  return { name, category, selfServe, fields,
    states: category === 'customer' ? states : states.map(({ onReply, ...state }) => state) };
}

const parseType = row => row && { ...row, selfServe: Boolean(row.selfServe), fields: JSON.parse(row.fields), states: JSON.parse(row.states) };
function parseTicket(row) {
  if (!row) return row;
  const { valueData, ...ticket } = row;
  return { ...ticket, values: JSON.parse(valueData) };
}

function visibleValues(fields, input, submittedByCustomer = false) {
  if (!record(input)) fail(400, 'Enter ticket attributes.');
  const data = Object.create(null);
  for (const field of fields) {
    if (submittedByCustomer && !field.customer) continue;
    if (field.condition && data[field.condition.field] !== field.condition.value) continue;
    const value = Object.hasOwn(input, field.key) ? input[field.key] : undefined;
    if (value === undefined || value === null || value === '') {
      if (field.required) fail(400, 'Enter ' + field.label + '.');
      continue;
    }
    if (field.kind === 'text' && typeof value === 'string') {
      if (!value.trim() && !field.required) continue;
      data[field.key] = bounded(value, field.label, 4000);
    } else if (field.kind === 'select' && field.options.includes(value)) {
      data[field.key] = value;
    } else if ((field.kind === 'number' && Number.isFinite(value)) || (field.kind === 'checkbox' && typeof value === 'boolean')) {
      data[field.key] = value;
    } else fail(400, 'Enter a valid value for ' + field.label + '.');
  }
  return data;
}

function projectCustomer(ticket, type) {
  const state = type.states.find(item => item.key === ticket.state);
  return { id: ticket.id, title: ticket.title, type: type.name, state: state.label,
    group: state.group, updatedAt: ticket.updatedAt,
    fields: type.fields.filter(field => field.customer && Object.hasOwn(ticket.values, field.key))
      .map(({ label, key }) => ({ label, value: ticket.values[key] })) };
}

/**
 * @param {ReturnType<typeof import('./inbox-routing.mjs').openInboxRouting>} routing
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openTickets(db, transaction, routing) {
  const typeColumns = 'id, name, category, fields, states, revision, self_serve AS selfServe';
  const findType = db.prepare('SELECT ' + typeColumns + ' FROM ticket_types WHERE workspace_id = ? AND id = ?');
  const typeIndex = db.prepare('SELECT ' + typeColumns + ' FROM ticket_types WHERE workspace_id = ? ORDER BY name COLLATE NOCASE, id');
  const createType = db.prepare(`INSERT INTO ticket_types(workspace_id, name, name_key, category, fields, states, self_serve)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`);
  const reviseType = db.prepare(`UPDATE OR IGNORE ticket_types SET name = ?, name_key = ?, category = ?, fields = ?, states = ?, self_serve = ?, revision = revision + 1
    WHERE workspace_id = ? AND id = ? RETURNING id`);
  const usedType = db.prepare('SELECT 1 FROM tickets WHERE workspace_id = ? AND type_id = ? LIMIT 1');
  const projection = `t.id, t.type_id AS typeId, a.name AS typeName, a.category, t.conversation_id AS conversationId,
    t.contact_id AS contactId, t.tracker_id AS trackerId, t.title, t.state, t.values_json AS valueData,
    t.visibility, t.created_at AS createdAt, t.updated_at AS updatedAt, t.revision, t.team_id AS teamId, t.assignee_id AS assigneeId,
    (SELECT count(*) FROM tickets r WHERE r.workspace_id = t.workspace_id AND r.tracker_id = t.id) AS linkedReports`;
  const from = ` FROM tickets t JOIN ticket_types a ON a.workspace_id = t.workspace_id AND a.id = t.type_id`;
  const find = db.prepare('SELECT ' + projection + from + ' WHERE t.workspace_id = ? AND t.id = ?');
  const customerThread = db.prepare('SELECT ' + projection + from +
    " WHERE t.workspace_id = ? AND t.conversation_id = ? AND t.visibility = 'shared' AND a.category = 'customer' ORDER BY t.id");
  const customerTickets = db.prepare('SELECT ' + projection + from +
    ` WHERE t.workspace_id = ? AND t.contact_id = ? AND t.visibility = 'shared' AND a.category = 'customer'
    AND NOT EXISTS (SELECT 1 FROM company_portal_requests p WHERE p.workspace_id = t.workspace_id AND p.ticket_id = t.id)
    AND (? = 0 OR t.conversation_id IS NULL OR EXISTS (SELECT 1 FROM conversations c
      WHERE c.id = t.conversation_id AND c.channel = 'chat' AND c.relay_channel IS NULL))
    ORDER BY t.updated_at DESC, t.id DESC`);
  const selfServeTypes = db.prepare('SELECT ' + typeColumns + " FROM ticket_types WHERE workspace_id = ? AND category = 'customer' AND self_serve = 1 ORDER BY name COLLATE NOCASE, id");
  const customerContact = db.prepare('SELECT name, email FROM contacts WHERE workspace_id = ? AND id = ?');
  const workspaceOwner = db.prepare("SELECT user_id AS id FROM active_memberships WHERE workspace_id = ? AND role = 'owner' ORDER BY user_id LIMIT 1");
  const context = db.prepare(`SELECT c.id, c.subject, COALESCE(c.relay_channel,c.channel) AS channel, c.team_id AS teamId, p.id AS contactId, p.name AS contact_name, p.email AS contact_email
    FROM conversations c JOIN contacts p ON p.workspace_id = c.workspace_id AND p.id = c.contact_id
    WHERE c.workspace_id = ? AND c.id = ?`);
  const insert = db.prepare(`INSERT INTO tickets(workspace_id, type_id, conversation_id, contact_id, tracker_id, title, state,
    values_json, visibility, author_id, created_at, updated_at, team_id, assignee_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`);
  const attachReplyThread = db.prepare(`UPDATE tickets SET conversation_id = ?, revision = revision + 1, updated_at = ?
    WHERE workspace_id = ? AND id = ?`);
  const update = db.prepare(`UPDATE tickets SET type_id = ?, tracker_id = ?, title = ?, state = ?, values_json = ?,
    updated_at = ?, team_id = ?, assignee_id = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?`);
  const addHistory = db.prepare('INSERT INTO ticket_history(workspace_id, ticket_id, actor_id, kind, detail, happened_at) VALUES (?, ?, ?, ?, ?, ?)');
  const history = db.prepare(`SELECT e.id, e.kind, e.detail, e.happened_at AS happenedAt, u.name AS actor
    FROM ticket_history e LEFT JOIN users u ON u.id = e.actor_id WHERE e.workspace_id = ? AND e.ticket_id = ? ORDER BY e.id DESC`);
  const teams = db.prepare('SELECT id, name FROM inbox_teams WHERE workspace_id = ? ORDER BY name COLLATE NOCASE, id');
  const teammates = db.prepare(`SELECT u.id, u.name, COALESCE('w' || wa.revision, 'g' || ua.revision) AS avatarVersion
    FROM active_memberships m JOIN users u ON u.id = m.user_id
    LEFT JOIN workspace_user_avatars wa ON wa.workspace_id = m.workspace_id AND wa.user_id = u.id
    LEFT JOIN user_avatars ua ON ua.user_id = u.id
    WHERE m.workspace_id = ? AND m.seat = 'full' ORDER BY u.name COLLATE NOCASE, u.id`);
  const addSnapshot = db.prepare(`INSERT INTO ticket_lifecycle(workspace_id, ticket_id, state, state_label, state_group,
    team_id, team_name, assignee_id, assignee_name, happened_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const snapshots = db.prepare(`SELECT state, state_label AS stateLabel, state_group AS stateGroup, team_name AS team,
    assignee_name AS assignee, happened_at AS startedAt FROM ticket_lifecycle WHERE workspace_id = ? AND ticket_id = ? ORDER BY id`);
  const queueScopes = db.prepare(`SELECT DISTINCT t.workspace_id AS workspace, t.team_id AS team
    FROM inbox_ticket_routing_queue q JOIN unfinished_tickets t ON t.id = q.ticket_id
    JOIN inbox_routing_settings s ON s.workspace_id = t.workspace_id AND s.ticket_mode <> 'excluded'
    JOIN inbox_routing_policies p ON p.workspace_id = t.workspace_id AND p.team_id = t.team_id AND p.algorithm = 'balanced'
    WHERE t.assignee_id IS NULL`);
  const nextQueued = db.prepare(`SELECT t.id FROM inbox_ticket_routing_queue q JOIN unfinished_tickets t ON t.id = q.ticket_id
    WHERE t.workspace_id = ? AND t.team_id = ? AND t.assignee_id IS NULL ORDER BY q.enqueued_at, q.ticket_id LIMIT 1`);
  const activeAssignments = db.prepare('SELECT id FROM unfinished_tickets WHERE workspace_id = ? AND assignee_id = ?');
  const enqueue = db.prepare('INSERT INTO inbox_ticket_routing_queue(ticket_id, enqueued_at) VALUES (?, ?) ON CONFLICT DO NOTHING');
  const clearQueue = db.prepare('DELETE FROM inbox_ticket_routing_queue WHERE ticket_id = ?');
  const createForm = db.prepare(`INSERT INTO ticket_forms(workspace_id, conversation_id, type_id, author_id, sent_at) VALUES (?, ?, ?, ?, ?) RETURNING id`);
  const formProjection = 'f.id, f.type_id AS typeId, f.sent_at AS sentAt, f.ticket_id AS ticketId, f.author_id AS authorId, a.name';
  const listForms = db.prepare('SELECT ' + formProjection + ' FROM ticket_forms f JOIN ticket_types a ON a.id = f.type_id ' +
    'WHERE f.workspace_id = ? AND f.conversation_id = ? ORDER BY f.id');
  const getForm = db.prepare('SELECT ' + formProjection + ' FROM ticket_forms f JOIN ticket_types a ON a.id = f.type_id ' +
    'WHERE f.workspace_id = ? AND f.conversation_id = ? AND f.id = ?');
  const completeForm = db.prepare('UPDATE ticket_forms SET ticket_id = ? WHERE workspace_id = ? AND id = ?');
  const usedInForm = db.prepare('SELECT 1 FROM ticket_forms WHERE workspace_id = ? AND type_id = ? LIMIT 1');
  const counts = db.prepare(`SELECT
    (SELECT count(*) FROM tickets WHERE workspace_id = ? AND created_at >= ?) AS created,
    (SELECT count(DISTINCT ticket_id) FROM (
      SELECT ticket_id, state_group, happened_at, lag(state_group) OVER (PARTITION BY ticket_id ORDER BY id) AS previous
      FROM ticket_lifecycle WHERE workspace_id = ?
    ) WHERE state_group = 'closed' AND previous <> 'closed' AND happened_at >= ?) AS resolved,
    (SELECT count(*) FROM tickets WHERE workspace_id = ?) AS total`);
  const previousBroadcast = db.prepare(`SELECT detail FROM ticket_history WHERE workspace_id = ? AND ticket_id = ? AND kind = 'tracker_update'
    AND json_extract(CASE WHEN json_valid(detail) THEN detail END, '$.requestId') = ? LIMIT 1`);
  const engineering = openTicketEngineering(db, transaction, { readTicket: ticket, readType: type, createTicket, editTicket, addHistory });

  async function ownership(workspace, input, current = {}) {
    const teamId = input.teamId === undefined ? current.teamId : input.teamId;
    const assigneeId = input.assigneeId === undefined ? current.assigneeId : input.assigneeId;
    const team = teamId == null ? null : (await teams.all(workspace)).find(item => item.id === teamId);
    const assignee = assigneeId == null ? null : (await teammates.all(workspace)).find(item => item.id === assigneeId);
    if ((teamId != null && !team) || (assigneeId != null && !assignee)) fail(400, 'Choose a team and teammate from this workspace.');
    return { team, assignee };
  }

  async function recordSnapshot(workspace, id, state, held, now) {
    await addSnapshot.run(workspace, id, state.key, state.label, state.group,
      held.team?.id ?? null, held.team?.name ?? null, held.assignee?.id ?? null, held.assignee?.name ?? null, now);
  }

  async function routeHolder(workspace, held, now) {
    if (held.assignee || !(await routing.canRouteTicket(workspace, held.team?.id))) return { held };
    const teamId = held.team.id;
    const assigneeId = !(await nextQueued.get(workspace, teamId)) && (await routing.ticketAssignee(workspace, teamId, now));
    if (!assigneeId) return { held, waitingForCapacity: true };
    return { held: await ownership(workspace, { teamId, assigneeId }), automatic: true };
  }

  async function releaseAssignee(workspace, actor, user, now) { return transaction(async () => {
    for (const { id } of (await activeAssignments.all(workspace, user))) {
      const current = await ticket(workspace, id);
      const held = await ownership(workspace, { teamId: current.teamId, assigneeId: null });
      const state = (await type(workspace, current.typeId)).states.find(item => item.key === current.state);
      await update.run(current.typeId, current.trackerId, current.title, current.state, JSON.stringify(current.values), now,
        current.teamId, null, workspace, id);
      await addHistory.run(workspace, id, actor, 'handoff', 'Assignee removed from the workspace', now);
      await recordSnapshot(workspace, id, state, held, now);
      if ((await routing.canRouteTicket(workspace, current.teamId))) await enqueue.run(id, now);
    }
  }); }

  async function drainAssignmentQueue(now) {
    if (!(await queueScopes.get())) return [];
    return transaction(async () => {
      const changed = new Set();
      for (const { workspace, team } of (await queueScopes.all())) {
        for (let dispatched = 0; dispatched < 50; dispatched++) {
          const queued = await nextQueued.get(workspace, team);
          if (!queued) break;
          const assigneeId = await routing.ticketAssignee(workspace, team, now);
          if (!assigneeId) break;
          const current = await ticket(workspace, queued.id);
          const held = await ownership(workspace, { teamId: team, assigneeId });
          await update.run(current.typeId, current.trackerId, current.title, current.state, JSON.stringify(current.values), now, team, assigneeId, workspace, current.id);
          await addHistory.run(workspace, current.id, null, 'handoff', 'Automatically assigned to ' + held.assignee.name, now);
          const state = (await type(workspace, current.typeId)).states.find(item => item.key === current.state);
          await recordSnapshot(workspace, current.id, state, held, now);
          await clearQueue.run(current.id);
          changed.add(workspace);
        }
      }
      return [...changed];
    });
  }

  async function type(workspace, id) {
    const result = idValid(id) && parseType(await findType.get(workspace, id));
    if (!result) fail(404, 'Ticket type not found.');
    return result;
  }

  async function ticket(workspace, id) {
    const result = idValid(id) && parseTicket(await find.get(workspace, id));
    if (!result) fail(404, 'Ticket not found.');
    return result;
  }

  async function sourceContext(workspace, conversation) {
    if (conversation === null || conversation === undefined) return null;
    const result = idValid(conversation) && (await context.get(workspace, conversation));
    if (!result) fail(404, 'Conversation not found.');
    return result;
  }

  async function prefill(workspace, typeId, conversationId) {
    const entry = await type(workspace, typeId);
    const source = await sourceContext(workspace, conversationId);
    const values = source ? Object.fromEntries(entry.fields.filter(field => field.prefill && source[field.prefill])
      .map(field => [field.key, source[field.prefill]])) : {};
    return { title: source?.subject.slice(0, 160) || '', values, source };
  }

  async function saveType(workspace, input, id = undefined) {
    return transaction(async () => {
      const old = id === undefined ? null : (await type(workspace, id));
      const config = typeInput(old && input?.selfServe === undefined ? { ...input, selfServe: old.selfServe } : input);
      if (old && input.revision !== old.revision) fail(412, 'The ticket type changed. Reload it and try again.');
      if (old && ((await usedType.get(workspace, id)) || (await usedInForm.get(workspace, id))) && (old.category !== config.category ||
          JSON.stringify(old.fields) !== JSON.stringify(config.fields) || JSON.stringify(old.states) !== JSON.stringify(config.states)))
        fail(409, 'This type already has tickets. Create a separate type to change its fields or states.');
      const args = [config.name, nameKey(config.name), config.category, JSON.stringify(config.fields), JSON.stringify(config.states), Number(config.selfServe)];
      const result = old ? (await reviseType.get(...args, workspace, id)) : (await createType.get(workspace, ...args));
      if (!result) fail(409, 'A ticket type already has this name.');
      return type(workspace, result.id);
    });
  }

  async function detail(workspace, id) {
    const result = await ticket(workspace, id);
    const entry = await type(workspace, result.typeId);
    const state = entry.states.find(item => item.key === result.state);
    return { ticket: { ...result, stateLabel: state.label, stateGroup: state.group }, type: entry,
      source: await sourceContext(workspace, result.conversationId), contact: result.contactId ? (await customerContact.get(workspace, result.contactId)) : null,
      history: (await history.all(workspace, id)).map(event => event.kind === 'tracker_update' ?
        { ...event, detail: JSON.parse(event.detail).summary } : event),
      ...await engineering.crossReferences(workspace, result) };
  }

  async function lifecycle(workspace, id) {
    await ticket(workspace, id);
    const points = await snapshots.all(workspace, id);
    const current = dateNow();
    return { intervals: points.map((point, index) => {
      const endedAt = points[index + 1]?.startedAt ?? null;
      return { ...point, endedAt, elapsedMs: Math.max(0, Date.parse(endedAt ?? current) - Date.parse(point.startedAt)) };
    }) };
  }

  async function updateLinkedReports(workspace, actor, id, input, deliver) {
    const { ids, requestId, group } = input || {};
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 || !ids.every(idValid) || new Set(ids).size !== ids.length)
      fail(400, 'Select 1 to 100 linked customer tickets.');
    if (typeof requestId !== 'string' || !/^[\w-]{16,80}$/.test(requestId)) fail(400, 'Reopen the tracker and send the update again.');
    if (group != null && !stateGroups.has(group)) fail(400, 'Choose a ticket state group.');
    const message = input.message ? bounded(input.message, 'Messenger update', 4000) : null;
    if (!message && !group) fail(400, 'Choose an update or enter a message.');
    const sortedIds = [...ids].sort((a, b) => a - b);
    return transaction(async () => {
      const tracker = await ticket(workspace, id);
      if (tracker.category !== 'tracker') fail(400, 'Choose a tracker ticket.');
      const persisted = await previousBroadcast.get(workspace, id, requestId);
      const signature = JSON.stringify({ ids: sortedIds, group: group ?? null, message });
      if (persisted) {
        const previous = JSON.parse(persisted.detail);
        if (previous.signature !== signature) fail(409, 'This update was already sent with different details.');
        return { updated: previous.updated, delivered: previous.delivered };
      }
      const linked = (await mapInOrder(sortedIds, async ticketId => {
        const row = await ticket(workspace, ticketId);
        if (row.trackerId !== id || row.category !== 'customer') fail(400, 'Select tickets linked to this tracker.');
        const source = await sourceContext(workspace, row.conversationId);
        if (message && (!source || source.channel !== 'chat' || row.visibility !== 'shared'))
          fail(400, 'Messenger updates require shared tickets from chat conversations.');
        const definition = await type(workspace, row.typeId);
        const state = definition.states.find(state => state.key === row.state);
        const next = group && state.group !== group ? definition.states.find(state => state.group === group) : state;
        if (!next) fail(400, 'A selected ticket type has no state in that group.');
        return { row, source, state, next };
      }));
      const now = dateNow();
      const recipients = new Set();
      let updated = 0;
      for (const { row, source, state, next } of linked) {
        if (message && !recipients.has(source.id)) {
          await deliver(source.id, message, now);
          recipients.add(source.id);
        }
        if (state.key === next.key) continue;
        await update.run(row.typeId, row.trackerId, row.title, next.key, JSON.stringify(row.values), now, row.teamId, row.assigneeId, workspace, row.id);
        if (next.group === 'closed') await clearQueue.run(row.id);
        await addHistory.run(workspace, row.id, actor, 'state', state.label + ' → ' + next.label + ' via tracker #' + id, now);
        await recordSnapshot(workspace, row.id, next, await ownership(workspace, {}, row), now);
        updated++;
      }
      const delivered = recipients.size;
      const summary = 'Tracker update changed ' + updated + ' ticket(s) and sent ' + delivered + ' Messenger message(s)';
      await addHistory.run(workspace, id, actor, 'tracker_update', JSON.stringify({ summary, requestId, signature, updated, delivered }), now);
      return { updated, delivered };
    });
  }

  async function sharedTracker(workspace, customerType, trackerId) {
    if (trackerId === null || trackerId === undefined) return null;
    if (customerType.category !== 'customer' || (await ticket(workspace, trackerId)).category !== 'tracker')
      fail(400, 'Only customer tickets can be linked to a tracker ticket.');
    return trackerId;
  }

  async function createTicket(workspace, actor, input, customerSubmission = null) { return transaction(async () => {
    if (!record(input) || (input.values !== undefined && !record(input.values))) fail(400, 'Enter ticket details.');
    const entry = await type(workspace, input.typeId);
    const source = await sourceContext(workspace, input.conversationId);
    const requestedContact = customerSubmission?.contactId;
    if (entry.category === 'customer' && !source && !requestedContact) fail(400, 'Open a customer conversation to create a shared ticket.');
    const seeded = requestedContact ? { title: '', values: {} } : (await prefill(workspace, entry.id, input.conversationId));
    const title = bounded(input.title ?? seeded.title, 'Ticket title', 160);
    const values = visibleValues(entry.fields, { ...seeded.values, ...input.values }, Boolean(customerSubmission));
    const trackerId = await sharedTracker(workspace, entry, input.trackerId);
    const visibility = entry.category === 'customer' && input.shared !== false ? 'shared' : 'internal';
    const now = dateNow();
    const inferredTeam = input.teamId === undefined && !input.assigneeId && (source || customerSubmission)
      ? (await routing.ticketTeam(workspace, source?.teamId, source?.channel)) : null;
    const requested = await ownership(workspace, inferredTeam ? { ...input, teamId: inferredTeam } : input);
    const { held, automatic, waitingForCapacity } = await routeHolder(workspace, requested, now);
    const firstState = entry.states[0];
    const { id } = await insert.get(workspace, entry.id, source?.id ?? null, source?.contactId ?? requestedContact ?? null, trackerId,
      title, firstState.key, JSON.stringify(values), visibility, actor, now, now, held.team?.id ?? null, held.assignee?.id ?? null);
    const event = requestedContact ? 'Customer submitted from Messenger' : customerSubmission ? 'Form submitted in conversation #' + source.id :
      source ? 'Created from conversation #' + source.id : 'Ticket created';
    await addHistory.run(workspace, id, customerSubmission ? null : actor, 'created', event, now);
    if (automatic) await addHistory.run(workspace, id, null, 'handoff', 'Automatically assigned to ' + held.assignee.name, now);
    if (waitingForCapacity) await enqueue.run(id, now);
    await recordSnapshot(workspace, id, firstState, held, now);
    return detail(workspace, id);
  }); }

  async function queueForm(workspace, actor, input, now) {
    if (!record(input)) fail(400, 'Choose a conversation and a customer ticket type.');
    const source = await sourceContext(workspace, input.conversationId);
    if (source?.channel !== 'chat') fail(400, 'Choose a Messenger conversation.');
    const entry = await type(workspace, input.typeId);
    if (entry.category !== 'customer' || !entry.fields.some(field => field.customer)) fail(400, 'Choose a customer ticket type with customer attributes.');
    const { id } = await createForm.get(workspace, input.conversationId, entry.id, actor, now);
    return { id, typeName: entry.name };
  }

  async function sendForm(workspace, actor, input) {
    return transaction(async () => queueForm(workspace,actor,input,dateNow()));
  }

  async function customerForms(workspace, conversationId) {
    return (await mapInOrder((await listForms.all(workspace, conversationId)), async row => {
      const entry = await type(workspace, row.typeId);
      const { values } = await prefill(workspace, row.typeId, conversationId);
      const fields = entry.fields.filter(field => field.customer).map(({ prefill: source, customer, ...field }) => field);
      return { id: row.id, name: row.name, ticketId: row.ticketId, fields,
        values: Object.fromEntries(fields.filter(field => Object.hasOwn(values, field.key)).map(field => [field.key, values[field.key]])) };
    }));
  }

  // guest: the visitor isn't signed in, so a ticket made from an email or another channel may be someone else's.
  async function messengerSpace(workspace, contactId, guest = false) {
    const own = contactId ? await customerTickets.all(workspace, contactId, guest ? 1 : 0) : [];
    const tickets = contactId ? (await mapInOrder(own, async row => {
      const projected = projectCustomer(parseTicket(row), await type(workspace, row.typeId));
      return row.conversationId && (await context.get(workspace, row.conversationId))?.channel === 'chat'
        ? { ...projected, conversationId: row.conversationId } : projected;
    })) : [];
    return { identified: Boolean(contactId), tickets, types: (await selfServeTypes.all(workspace)).map(row => {
      const { id, name, fields } = parseType(row);
      return { id, name, fields: fields.filter(field => field.customer).map(({ customer, prefill, ...field }) => field) };
    }) };
  }

  async function createMessengerTicket(workspace, contactId, input) { return transaction(async () => {
    const entry = await type(workspace, input?.typeId);
    if (entry.category !== 'customer' || !entry.selfServe) fail(404, 'This ticket form is unavailable.');
    const contact = await customerContact.get(workspace, contactId);
    const owner = await workspaceOwner.get(workspace);
    if (!contact || !owner) fail(404, 'This ticket workspace is unavailable.');
    if (!record(input.values)) fail(400, 'Enter ticket attributes.');
    const prefilled = Object.fromEntries(entry.fields.filter(field => field.customer && field.prefill?.startsWith('contact_'))
      .map(field => [field.key, contact[field.prefill.slice('contact_'.length)]]));
    const result = await createTicket(workspace, owner.id, { typeId: entry.id, title: input.title, values: { ...prefilled, ...input.values } }, { contactId });
    return projectCustomer(result.ticket, entry);
  }); }

  async function submitForm(workspace, conversationId, id, values) {
    return transaction(async () => {
      const form = idValid(id) && (await getForm.get(workspace, conversationId, id));
      if (!form) fail(404, 'This ticket form is unavailable.');
      if (form.ticketId) return form.ticketId;
      if (!record(values)) fail(400, 'Enter ticket attributes.');
      const result = await createTicket(workspace, form.authorId, { typeId: form.typeId, conversationId, values }, form);
      await completeForm.run(result.ticket.id, workspace, id);
      return result.ticket.id;
    });
  }

  async function edit(workspace, actor, id, input) {
    if (!record(input)) fail(400, 'Enter ticket details.');
    return transaction(async () => editTicket(workspace, actor, id, input));
  }

  async function editTicket(workspace, actor, id, input, engineeringIssueId) { return transaction(async () => {
    const current = await ticket(workspace, id);
    if (input.revision !== current.revision) fail(412, 'The ticket changed. Reload it and try again.');
    const oldType = await type(workspace, current.typeId);
    const entry = input.typeId === undefined ? oldType : (await type(workspace, input.typeId));
    if (entry.category !== oldType.category) fail(400, 'The new type must use the same ticket category.');
    const oldState = oldType.states.find(item => item.key === current.state);
    const nextState = input.state ?? (entry.states.find(item => item.key === current.state) ||
      entry.states.find(item => item.group === oldState.group) || entry.states[0]).key;
    const state = entry.states.find(item => item.key === nextState);
    if (!state) fail(400, 'Choose a state defined by the ticket type.');
    const compatible = entry.id === oldType.id ? current.values : Object.fromEntries(entry.fields.filter(field => {
      const previous = oldType.fields.find(item => item.key === field.key);
      return previous?.kind === field.kind && (!field.customer || previous.customer) &&
        (field.kind !== 'select' || field.options.includes(current.values[field.key])) && Object.hasOwn(current.values, field.key);
    }).map(field => [field.key, current.values[field.key]]));
    const values = engineeringIssueId ? current.values : visibleValues(entry.fields, input.values ?? compatible);
    const title = bounded(input.title ?? current.title, 'Ticket title', 160);
    const trackerId = await sharedTracker(workspace, entry, input.trackerId === undefined ? current.trackerId : input.trackerId);
    const now = dateNow();
    const requested = await ownership(workspace, input, current);
    const teamChanged = current.teamId !== (requested.team?.id ?? null);
    if (teamChanged || requested.assignee || state.group === 'closed') await clearQueue.run(id);
    const shouldRoute = (teamChanged || oldState.group === 'closed') && state.group !== 'closed';
    const { held, automatic, waitingForCapacity } = shouldRoute ? (await routeHolder(workspace, requested, now)) : { held: requested };
    if (waitingForCapacity) await enqueue.run(id, now);
    const team = held.team?.id ?? null;
    const assignee = held.assignee?.id ?? null;
    await update.run(entry.id, trackerId, title, state.key, JSON.stringify(values), now, team, assignee, workspace, id);
    if (entry.id !== oldType.id) await addHistory.run(workspace, id, actor, 'type', oldType.name + ' → ' + entry.name, now);
    if (oldState.key !== state.key) await addHistory.run(workspace, id, actor, 'state', oldState.label + ' → ' + state.label +
      (engineeringIssueId ? ' via engineering issue #' + engineeringIssueId : ''), now);
    if (current.trackerId !== trackerId) await addHistory.run(workspace, id, actor, 'tracker', trackerId ? 'Linked to tracker #' + trackerId : 'Tracker link removed', now);
    if (title !== current.title || JSON.stringify(current.values) !== JSON.stringify(values))
      await addHistory.run(workspace, id, actor, 'fields', 'Ticket details updated', now);
    if (current.teamId !== team || current.assigneeId !== assignee) {
      const labels = [held.team?.name, held.assignee?.name].filter(Boolean);
      await addHistory.run(workspace, id, automatic ? null : actor, 'handoff',
        labels.length ? (automatic ? 'Automatically assigned to ' : 'Assigned to ') + labels.join(' · ') : 'Unassigned', now);
    }
    if (current.teamId !== team || current.assigneeId !== assignee || oldState.key !== state.key || entry.id !== oldType.id)
      await recordSnapshot(workspace, id, state, held, now);
    if (entry.id !== oldType.id) await engineering.clearMappings(workspace, current, now);
    if (entry.category === 'tracker' && oldState.key !== state.key) await engineering.propagate(workspace, actor, id, state.key);
    return detail(workspace, id);
  }); }

  async function onCustomerReply(workspace, conversationId, now) { return transaction(async () => {
    for (const row of await customerThread.all(workspace, conversationId)) {
      const entry = await type(workspace, row.typeId);
      const state = entry.states.find(item => item.key === row.state);
      if (!state.onReply) continue;
      const next = entry.states.find(item => item.key === state.onReply);
      await update.run(row.typeId, row.trackerId, row.title, next.key, row.valueData, now, row.teamId, row.assigneeId, workspace, row.id);
      await addHistory.run(workspace, row.id, null, 'customer_reply', state.label + ' → ' + next.label, now);
      await recordSnapshot(workspace, row.id, next, await ownership(workspace, {}, row), now);
    }
  }); }

  async function applyWorkflowState(workspace, conversationId, typeId, stateKey, now) { return transaction(async () => {
    const entry = await type(workspace, typeId);
    const next = entry.states.find(state => state.key === stateKey);
    if (entry.category !== 'customer' || !next) fail(400, 'The workflow ticket state is unavailable.');
    for (const row of await customerThread.all(workspace, conversationId)) {
      if (row.typeId !== typeId || row.state === stateKey) continue;
      const previous = entry.states.find(state => state.key === row.state);
      await update.run(row.typeId, row.trackerId, row.title, next.key, row.valueData, now, row.teamId, row.assigneeId, workspace, row.id);
      await addHistory.run(workspace, row.id, null, 'state', previous.label + ' → ' + next.label, now);
      if (next.group === 'closed') await clearQueue.run(row.id);
      await recordSnapshot(workspace, row.id, next, await ownership(workspace, {}, row), now);
    }
  }); }

  async function list(workspace, { query = '', typeId, group, category, sharedOnly, conversationId, trackerId, start, finish, teamId, assigneeId, limit = 150 } = {}) {
    const conditions = ['t.workspace_id = ?'];
    const args = [workspace];
    if (category) {
      if (!categories.has(category)) fail(400, 'Choose a ticket category.');
      conditions.push('a.category = ?');
      args.push(category);
    }
    if (sharedOnly) conditions.push("t.visibility = 'shared'");
    if (typeId !== undefined) {
      await type(workspace, typeId);
      conditions.push('t.type_id = ?');
      args.push(typeId);
    }
    if (group) {
      if (!stateGroups.has(group)) fail(400, 'Choose Open, Waiting, or Closed.');
      conditions.push("EXISTS (SELECT 1 FROM json_each(a.states) s WHERE json_extract(s.value, '$.key') = t.state AND json_extract(s.value, '$.group') = ?)");
      args.push(group);
    }
    if (conversationId !== undefined) {
      await sourceContext(workspace, conversationId);
      conditions.push('t.conversation_id = ?');
      args.push(conversationId);
    }
    if (trackerId !== undefined) {
      if ((await ticket(workspace, trackerId)).category !== 'tracker') fail(400, 'Choose a tracker ticket.');
      conditions.push('t.tracker_id = ?');
      args.push(trackerId);
    }
    if (start && finish) {
      conditions.push('t.created_at >= ?', 't.created_at < ?');
      args.push(start, finish);
    }
    if (teamId !== undefined) {
      conditions.push('t.team_id = ?');
      args.push(teamId);
    }
    if (assigneeId !== undefined) {
      conditions.push('t.assignee_id IS ?');
      args.push(assigneeId);
    }
    const term = query.trim().slice(0, 120);
    if (term) {
      const matchedId = /^#?([1-9]\d{0,15})$/.exec(term);
      if (matchedId) {
        conditions.push('t.id = ?');
        args.push(Number(matchedId[1]));
      } else {
        conditions.push('instr(lower(t.title), lower(?)) > 0');
        args.push(term);
      }
    }
    return (await db.prepare('SELECT ' + projection + ', a.states' + from + ' WHERE ' + conditions.join(' AND ') +
      ' ORDER BY t.updated_at DESC, t.id DESC LIMIT ?').all(...args, limit)).map(row => {
      const { valueData, states, ...summary } = row;
      const state = JSON.parse(states).find(item => item.key === row.state);
      return { ...summary, stateLabel: state.label, stateGroup: state.group };
    });
  }

  async function addNote(workspace, actor, id, input) {
    const body = bounded(input?.body, 'Internal note', 4000);
    return transaction(async () => {
      await ticket(workspace, id);
      await addHistory.run(workspace, id, actor, 'note', body, dateNow());
      return detail(workspace, id);
    });
  }

  async function replyThread(workspace, id, actor, createThread) { return transaction(async () => {
    const current = await detail(workspace, id);
    const { ticket } = current;
    if (ticket.category !== 'customer' || ticket.visibility !== 'shared' || !ticket.contactId)
      fail(404, 'Customer ticket not found.');
    if (ticket.conversationId !== null || !createThread) return current;
    const now = dateNow();
    const conversation = await createThread(ticket, now);
    await attachReplyThread.run(conversation, now, workspace, id);
    await addHistory.run(workspace, id, actor, 'conversation', 'Conversation started for this ticket', now);
    return detail(workspace, id);
  }); }

  async function report(workspace, days) {
    if (![7, 30, 90, 365].includes(days)) fail(400, 'Choose a reporting date range.');
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    return { ...await counts.get(workspace, since, workspace, since, workspace), tickets: await list(workspace) };
  }

  return { types: async workspace => (await typeIndex.all(workspace)).map(parseType), saveType, list, detail, prefill, edit, addNote, replyThread, onCustomerReply,
    applyWorkflowState, drainAssignmentQueue, releaseAssignee,
    changeEngineeringLink: async (workspace, user, id, input) => {
      await engineering.change(workspace, user, id, input, dateNow());
      return detail(workspace, id);
    },
    create: (workspace, actor, input) => transaction(async () => createTicket(workspace, actor, input)),
    config: async workspace => ({
      teams: await teams.all(workspace),
      teammates: (await teammates.all(workspace)).map(({ avatarVersion, ...member }) => {
        const avatarUrl = workspaceAvatarUrl(workspace, member.id, avatarVersion);
        return avatarUrl ? { ...member, avatarUrl } : member;
      }),
    }),
    sendForm, queueForm, customerForms, submitForm, messengerSpace, createMessengerTicket, lifecycle, report, updateLinkedReports,
    forms: async (workspace, conversation) => {
      await sourceContext(workspace, conversation);
      return (await listForms.all(workspace, conversation)).map(({ authorId, ...form }) => form);
    },
    customerThread: async (workspace, conversationId) => (await mapInOrder((await customerThread.all(workspace, conversationId)), async row => projectCustomer(parseTicket(row), await type(workspace, row.typeId)))),
  };
}
