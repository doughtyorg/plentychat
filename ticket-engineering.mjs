import { mapInOrder } from './in-order.mjs';
const record = value => value && typeof value === 'object' && !Array.isArray(value);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ readTicket: (...args: any[]) => Promise<any>, readType: (...args: any[]) => Promise<any>, createTicket: (...args: any[]) => Promise<any>, editTicket: (...args: any[]) => Promise<any> }} options2
 */
export function openTicketEngineering(db, transaction, { readTicket, readType, createTicket, editTicket, addHistory }) {
  const byTicket = db.prepare(`SELECT e.issue_id AS issueId,e.state_map AS mapping
    FROM ticket_engineering_links e WHERE e.workspace_id=? AND e.operational_id=?`);
  const byIssue = db.prepare(`SELECT operational_id AS id,state_map AS mapping FROM ticket_engineering_links
    WHERE workspace_id=? AND issue_id=? ORDER BY operational_id`);
  const insert = db.prepare('INSERT INTO ticket_engineering_links(workspace_id,operational_id,issue_id) VALUES(?,?,?)');
  const saveMapping = db.prepare('UPDATE ticket_engineering_links SET state_map=? WHERE workspace_id=? AND operational_id=?');
  const unlink = db.prepare('DELETE FROM ticket_engineering_links WHERE workspace_id=? AND operational_id=?');
  const bump = db.prepare('UPDATE tickets SET revision=revision+1,updated_at=? WHERE workspace_id=? AND id=?');

  async function summary(workspace, id) {
    const ticket = await readTicket(workspace, id);
    const { states } = await readType(workspace, ticket.typeId);
    return { id, title: ticket.title, stateLabel: states.find(state => state.key === ticket.state).label, states };
  }

  async function crossReferences(workspace, ticket) {
    if (ticket.category === 'tracker') {
      const rows = await byIssue.all(workspace, ticket.id);
      return rows.length ? { operationalTickets: (await mapInOrder(rows, row => summary(workspace, row.id))) } : {};
    }
    const row = await byTicket.get(workspace, ticket.id);
    return row ? { engineeringIssue: { ...await summary(workspace, row.issueId), mapping: JSON.parse(row.mapping) } } : {};
  }

  async function change(workspace, actor, id, input, now) {
    if (!record(input) || !['create', 'link', 'configure', 'unlink'].includes(input.action))
      fail(400, 'Choose a valid engineering link action.');
    return transaction(async () => {
      const operational = await readTicket(workspace, id);
      if (operational.category === 'tracker') fail(400, 'Create engineering links from an operational ticket.');
      if (operational.revision !== input.revision) fail(412, 'The ticket changed. Reload it and try again.');
      const linked = await byTicket.get(workspace, id);
      const connecting = ['create', 'link'].includes(input.action);
      if (connecting && linked) fail(409, 'This ticket already has an engineering issue.');
      if (!connecting && !linked) fail(404, 'This ticket has no engineering issue.');
      let issueId = linked?.issueId;
      let activity;
      if (connecting) {
        if (input.action === 'create') {
          const issue = input.issue;
          if (!record(issue) || (await readType(workspace, issue.typeId)).category !== 'tracker')
            fail(400, 'Choose a Tracker ticket type for the engineering issue.');
          issueId = (await createTicket(workspace, actor, { title: issue.title, typeId: issue.typeId, values: issue.values,
            teamId: issue.teamId, assigneeId: issue.assigneeId })).ticket.id;
        } else {
          const issue = await readTicket(workspace, input.issueId);
          if (issue.category !== 'tracker') fail(400, 'Choose a Tracker ticket from this workspace.');
          issueId = issue.id;
        }
        await insert.run(workspace, id, issueId);
        activity = 'Linked to engineering issue #' + issueId;
        await addHistory.run(workspace, issueId, actor, 'engineering', 'Linked operational ticket #' + id, now);
      } else if (input.action === 'configure') {
        const mapping = input.mapping;
        const issue = await summary(workspace, issueId);
        const { states } = await readType(workspace, operational.typeId);
        if (!record(mapping) || Object.entries(mapping).some(([from, to]) =>
          !issue.states.some(state => state.key === from) || !states.some(state => state.key === to)))
          fail(400, 'Map each engineering state to an available operational ticket state.');
        await saveMapping.run(JSON.stringify(mapping), workspace, id);
        activity = 'Updated state mapping for engineering issue #' + issueId;
      } else {
        await unlink.run(workspace, id);
        activity = 'Removed engineering issue #' + issueId + ' link';
        await addHistory.run(workspace, issueId, actor, 'engineering', 'Unlinked operational ticket #' + id, now);
      }
      await addHistory.run(workspace, id, actor, 'engineering', activity, now);
      await bump.run(now, workspace, id);
      return issueId;
    });
  }

  async function clearMappings(workspace, ticket, now) { return transaction(async () => {
    const links = ticket.category === 'tracker' ? (await byIssue.all(workspace, ticket.id)) :
      [{ id: ticket.id, mapping: (await byTicket.get(workspace, ticket.id))?.mapping }];
    for (const { id, mapping } of links) {
      if (!mapping || mapping === '{}') continue;
      await saveMapping.run('{}', workspace, id);
      if (id !== ticket.id) await bump.run(now, workspace, id);
    }
  }); }

  async function propagate(workspace, actor, issueId, state) {
    for (const row of (await byIssue.all(workspace, issueId))) {
      const mapping = JSON.parse(row.mapping);
      if (!Object.hasOwn(mapping, state)) continue;
      const mapped = mapping[state];
      const current = await readTicket(workspace, row.id);
      if (current.state !== mapped) await editTicket(workspace, actor, row.id, { revision: current.revision, state: mapped }, issueId);
    }
  }

  return { crossReferences, change, clearMappings, propagate };
}
