import { workingTimeBetween } from './office-hours.mjs';

export const assignmentDefinitions = {
  officeFirstReply: 'Median working time from the first customer message to the first teammate reply, using workspace office hours.',
  officeFollowup: 'Median working time from a customer follow-up to the next teammate reply, using workspace office hours.',
  officeClose: 'Median working time from the first customer message to first closure, using workspace office hours.',
  assignedWorking: 'Total time the conversation was open and assigned to a teammate, counted against the office hours of the inbox holding it at the time.',
  assignedToReply: 'Working time from the current teammate assignment or customer message, whichever is later, to that teammate’s reply.',
  assignedToClose: 'Working time from the most recent teammate assignment to closure by that teammate.',
  teamToReply: 'Working time from the team assignment or customer message, whichever is later, to the reply sent while that team held the conversation.',
  teamToClose: 'Working time from the team assignment to closure. A change of teammate within the team keeps the same team start.',
  trackedReplies: 'Public teammate messages grouped by the inbox that held the conversation when each reply was sent.',
  trackedNotes: 'Private notes grouped by the inbox that held the conversation when each note was added.',
  trackedReassignments: 'Teammate changes after the initial assignment. The count belongs to the new teammate and their inbox.',
  firstContact: 'Share of conversations with one teammate reply group before first closure. Consecutive replies by the same teammate count as one group.',
};

export const isAssignmentMetric = metric => Object.hasOwn(assignmentDefinitions, metric);

/**
 * @param {ReturnType<typeof import('./office-hours.mjs').openOfficeHours>} officeHours
 * @param {import('./db.mjs').Database} db
 */
export function openAssignmentTimeline(db, officeHours) {
  const recordState = db.prepare(`INSERT INTO conversation_ownership_events(workspace_id, conversation_id, team_id, assignee_id, occurred_at)
    SELECT c.workspace_id, c.id, c.team_id, c.assignee_id, ? FROM conversations c
    WHERE c.workspace_id = ? AND c.id = ? AND NOT EXISTS (
      SELECT 1 FROM (SELECT e.team_id, e.assignee_id FROM conversation_ownership_events e
        WHERE e.conversation_id = c.id ORDER BY e.id DESC LIMIT 1) AS latest
      WHERE latest.team_id IS c.team_id AND latest.assignee_id IS c.assignee_id
    )`);

  async function attach(workspace, records, assignments, messages, changes, asOf) {
    const owners = Map.groupBy(assignments, row => row.id);
    const states = Map.groupBy(changes, row => row.id);
    // The office hours of every team the work passed through, read before the timing below (which is synchronous).
    const calendars = new Map();
    for (const team of new Set([null, ...assignments.map(row => row.team ?? null)]))
      calendars.set(team, await officeHours.effective(workspace, team ?? 0));
    const seconds = (team, start, end) => {
      if (!calendars.has(team ?? null)) throw new Error(`Office hours for team ${team} were not read before timing.`);
      return workingTimeBetween(calendars.get(team ?? null), start, end) / 1000;
    };
    for (const row of records.values()) addActivity(row, owners.get(row.id) ?? [], states.get(row.id) ?? [],
      messages.get(row.id) ?? [], asOf, seconds);
  }

  return { record: (workspace, id, date) => recordState.run(date, workspace, id), attach };
}

function addActivity(row, ownership, changes, messages, asOf, clock) {
  const started = Date.parse(row.startedAt);
  const assigned = ownership.map(event => ({ ...event, startsAt: Date.parse(event.occurredAt) }));
  const statuses = changes.map(change => ({ ...change, at: Date.parse(change.occurredAt) }));
  const metrics = Object.fromEntries(Object.keys(assignmentDefinitions).map(key => [key, []]));
  const push = (key, value, author, team, date) => metrics[key].push({ value, author, team, date });
  const currentOwner = at => assigned.findLast(record => record.startsAt <= at);
  const teamStart = assignment => {
    let index = assigned.indexOf(assignment);
    while (index && assigned[index - 1].team === assignment.team) index--;
    return assigned[index].startsAt;
  };
  const initialStatus = statuses.length ? 'open' : row.status;
  const lastStatus = statuses.at(-1);
  const timelineEnd = lastStatus?.status === 'resolved' ? lastStatus.at : asOf;
  const displayIntervals = [];
  const totalByOwner = new Map();
  row.assignmentMetrics = metrics;
  row.ownership = displayIntervals;
  let formerAssignee;
  assigned.forEach((entry, index) => {
    if (entry.assignee !== null) {
      if (formerAssignee !== undefined && formerAssignee !== entry.assignee)
        push('trackedReassignments', 1, entry.assignee, entry.team, entry.occurredAt);
      formerAssignee = entry.assignee;
    }
    const start = Math.max(started, entry.startsAt);
    const end = Math.min(timelineEnd, assigned[index + 1]?.startsAt ?? timelineEnd);
    if (end <= start) return;
    const boundaries = [start, ...statuses.filter(status => status.at > start && status.at < end).map(status => status.at), end];
    let handling = 0;
    for (let part = 0; part < boundaries.length - 1; part++) {
      const from = boundaries[part];
      const status = statuses.findLast(row => row.at <= from)?.status ?? initialStatus;
      if (entry.assignee !== null && status === 'open') handling += clock(entry.team, from, boundaries[part + 1]);
    }
    if (handling) {
      const key = `${entry.team}:${entry.assignee}`;
      const previous = totalByOwner.get(key);
      totalByOwner.set(key, { value: handling + (previous?.value ?? 0), team: entry.team, author: entry.assignee, date: entry.occurredAt });
    }
    displayIntervals.push({ start, end, handling, team: entry.team, assignee: entry.assignee, actors: new Map() });
  });
  metrics.assignedWorking.push(...totalByOwner.values());

  let pendingAt = started;
  let answered = false;
  let previousReplyAuthor = null;
  let responseGroups = 0;
  const close = statuses.find(status => status.status === 'resolved');
  for (const message of messages) {
    const { sender, author, createdAt, capturedTeam, captured } = message;
    const at = Date.parse(createdAt);
    if (at < started) continue;
    if (sender === 'customer') {
      pendingAt ??= at;
      previousReplyAuthor = null;
      continue;
    }
    if (!author) continue;
    const assignment = currentOwner(at);
    const team = captured ? capturedTeam : assignment?.team;
    if (captured || assignment) {
      push(sender === 'note' ? 'trackedNotes' : 'trackedReplies', 1, author, team ?? null, createdAt);
      const interval = displayIntervals.findLast(item => item.team === team && item.start <= at && item.end >= at);
      if (interval) {
        const activity = interval.actors.get(author) ?? { replies: 0, notes: 0 };
        activity[sender === 'note' ? 'notes' : 'replies']++;
        interval.actors.set(author, activity);
      }
    }
    if (sender === 'note') continue;
    if ((!close || at <= close.at) && previousReplyAuthor !== author) responseGroups++;
    previousReplyAuthor = author;
    if (pendingAt === null) continue;
    push(answered ? 'officeFollowup' : 'officeFirstReply', clock(null, pendingAt, at), author, team ?? null, createdAt);
    if (assignment?.assignee === author)
      push('assignedToReply', clock(team, Math.max(assignment.startsAt, pendingAt), at), author, team ?? null, createdAt);
    if (assignment?.team != null)
      push('teamToReply', clock(team, Math.max(teamStart(assignment), pendingAt), at), author, team ?? null, createdAt);
    answered = true;
    pendingAt = null;
  }
  if (close) {
    const assignment = currentOwner(close.at);
    const team = assignment?.team ?? null;
    const author = close.author ?? assignment?.assignee ?? null;
    push('officeClose', clock(null, started, close.at), author, team, close.occurredAt);
    if (assignment?.assignee && assignment.assignee === author)
      push('assignedToClose', clock(team, Math.max(started, assignment.startsAt), close.at), author, team, close.occurredAt);
    if (assignment?.team != null)
      push('teamToClose', clock(team, Math.max(started, teamStart(assignment)), close.at), author, team, close.occurredAt);
    if (responseGroups) push('firstContact', Number(responseGroups === 1), author, team, close.occurredAt);
  }
}
