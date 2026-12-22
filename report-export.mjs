import { csvRows } from './csv.mjs';

const day = 86_400_000;
const exportLimit = 25_000;
const datasets = {
  conversations: {
    label: 'Conversations',
    columns: {
      id: 'Conversation ID', subject: 'Subject', contact: 'Contact', startedAt: 'Started (UTC)', status: 'Status',
      channel: 'Channel', team: 'Team', assignee: 'Assignee', firstReply: 'First reply (seconds)', resolveTime: 'Time to close (seconds)', rating: 'Rating',
    },
    statuses: { open: 'Open', waiting: 'Waiting', resolved: 'Closed' },
    defaults: ['id', 'subject', 'status', 'startedAt'],
  },
  tickets: {
    label: 'Tickets',
    columns: {
      id: 'Ticket ID', title: 'Title', typeName: 'Ticket type', stateLabel: 'State', stateGroup: 'Status group',
      visibility: 'Visibility', team: 'Team', assignee: 'Assignee', createdAt: 'Created (UTC)', updatedAt: 'Updated (UTC)',
      conversationId: 'Conversation ID', trackerId: 'Tracker ID',
    },
    statuses: { open: 'Open', waiting: 'Waiting', closed: 'Closed' },
    defaults: ['id', 'title', 'typeName', 'stateLabel', 'createdAt'],
  },
};

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function date(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return NaN;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) return NaN;
  return timestamp;
}

function selectedId(value, records, label) {
  if (!value) return undefined;
  const match = records.find(record => String(record.id) === value);
  if (!match) fail('Choose a ' + label + ' from this workspace.');
  return match.id;
}

/**
 * @param {Awaited<ReturnType<typeof import('./store.mjs').openStore>>['tickets']} tickets
 */
export function openReportExport(reports, tickets) {
  async function catalog(workspace, user) {
    const { tags, conversationTags } = await reports.catalog(workspace, user);
    return { datasets, ...await tickets.config(workspace.id), tags, conversationTags,
      ticketTypes: (await tickets.types(workspace.id)).map(({ id, name }) => ({ id, name })) };
  }

  async function generate(workspace, input) {
    if (!input || !Object.hasOwn(datasets, input.dataset)) fail('Choose a dataset.');
    const { dataset, from, to, filters = {}, mode } = input;
    if (!['preview', 'download'].includes(mode)) fail('Choose preview or download.');
    const definition = datasets[dataset];
    if (!Array.isArray(input.columns) || !input.columns.length || new Set(input.columns).size !== input.columns.length ||
      input.columns.some(key => typeof key !== 'string' || !Object.hasOwn(definition.columns, key))) fail('Choose at least one valid column.');
    const start = date(from);
    const end = date(to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || end - start >= 366 * day)
      fail('Choose a valid date range of up to 366 days.');
    if (!filters || typeof filters !== 'object' || Array.isArray(filters)) fail('Choose valid dataset filters.');
    const { status = '', channel = '', type = '', team = '', teammate = '', tag = '', conversationTag = '' } = filters;
    if (status && !Object.hasOwn(definition.statuses, status)) fail('Choose a valid status.');
    let records;
    if (dataset === 'conversations') {
      records = await reports.datasetConversations(workspace, start, end + day, { status, channel, team, teammate, tag, conversationTag });
    } else {
      const config = await tickets.config(workspace.id);
      const teamId = selectedId(team, config.teams, 'team');
      const assigneeId = teammate === 'unassigned' ? null : selectedId(teammate, config.teammates, 'teammate');
      const typeId = selectedId(type, await tickets.types(workspace.id), 'ticket type');
      const teamNames = new Map((config.teams).map(({ id, name }) => [id, name]));
      const assigneeNames = new Map(config.teammates.map(({ id, name }) => [id, name]));
      records = (await tickets.list(workspace.id, { group: status, typeId, teamId, assigneeId,
        start: new Date(start).toISOString(), finish: new Date(end + day).toISOString(), limit: exportLimit + 1,
      })).map(row => ({ ...row, team: teamNames.get(row.teamId), assignee: assigneeNames.get(row.assigneeId),
        stateGroup: definition.statuses[row.stateGroup], visibility: row.visibility === 'shared' ? 'Shared with customer' : 'Internal',
      }));
    }
    if (records.length > exportLimit) fail('Narrow the export to 25,000 records or fewer.');
    const columns = input.columns.map(key => definition.columns[key]);
    const values = record => input.columns.map(key => record[key] ?? null);
    if (mode === 'preview') return { columns, rows: records.slice(0, 25).map(values), total: records.length };
    return { filename: dataset + '-' + from + '-through-' + to + '.csv', csv: csvRows(columns, records.map(values)) };
  }

  return { catalog, generate };
}
