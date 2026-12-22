export const metrics = {
  started: { label: 'New conversations', unit: 'count' },
  answered: { label: 'Conversations answered', unit: 'count' },
  responseRate: { label: 'Conversations answered', unit: 'percent' },
  replies: { label: 'Replies sent', unit: 'count' },
  firstReply: { label: 'Median first response time', unit: 'duration' },
  replyTime: { label: 'Median follow-up response time', unit: 'duration' },
  closed: { label: 'Conversations closed', unit: 'count' },
  closeRate: { label: 'Resolution rate', unit: 'percent' },
  resolveTime: { label: 'Median time to close', unit: 'duration' },
  reopens: { label: 'Reopens after close', unit: 'count' },
  notes: { label: 'Internal notes', unit: 'count' },
  ratings: { label: 'Conversations rated', unit: 'count' },
  csat: { label: 'Positive ratings', unit: 'percent' },
  averageRating: { label: 'Average rating', unit: 'rating' },
  sla: { label: 'First response within target', unit: 'percent' },
  slaBreaches: { label: 'SLA breaches', unit: 'count' },
  slaMet: { label: 'SLA targets met', unit: 'percent' },
  officeFirstReply: { label: 'Median first response within office hours', unit: 'duration' },
  officeFollowup: { label: 'Median follow-up response within office hours', unit: 'duration' },
  officeClose: { label: 'Median time to close within office hours', unit: 'duration' },
  assignedWorking: { label: 'Assigned open time within office hours', unit: 'sumDuration' },
  assignedToReply: { label: 'Median teammate assignment to reply within office hours', unit: 'duration' },
  assignedToClose: { label: 'Median teammate assignment to close within office hours', unit: 'duration' },
  teamToReply: { label: 'Median team assignment to reply within office hours', unit: 'duration' },
  teamToClose: { label: 'Median team assignment to close within office hours', unit: 'duration' },
  trackedReplies: { label: 'Replies by team at send time', unit: 'count' },
  trackedNotes: { label: 'Notes by team at creation time', unit: 'count' },
  trackedReassignments: { label: 'Teammate reassignments', unit: 'count' },
  firstContact: { label: 'Closed on first contact', unit: 'percent' },
};

export const slaTargetLabels = { first: 'First reply', next: 'Next reply', close: 'Time to close' };
export const dimensions = { none: 'None', day: 'Day', week: 'Week', month: 'Month', teammate: 'Teammate', team: 'Team inbox', status: 'Status',
  tag: 'Contact tag', conversationTag: 'Conversation tag', slaPolicy: 'SLA policy', slaTarget: 'SLA target' };
export const chartTypes = { number: 'Number', bars: 'Bar chart', table: 'Table' };

const chart = (metric, breakdown = 'none', type = breakdown === 'none' ? 'number' : 'bars') => ({ metric, breakdown, type });
export const reportTemplates = [
  { id: 'overview', name: 'Overview', charts: [
    chart('started'), chart('firstReply'), chart('closeRate'), chart('csat'), chart('started', 'day'), chart('replies', 'teammate', 'table'),
  ] },
  { id: 'conversations', name: 'Conversations', charts: [
    chart('started'), chart('answered'), chart('replies'), chart('started', 'day'), chart('started', 'status', 'table'),
    chart('started', 'conversationTag', 'table'), chart('started', 'tag', 'table'),
  ] },
  { id: 'responsiveness', name: 'Responsiveness', charts: [
    chart('firstReply'), chart('replyTime'), chart('responseRate'), chart('firstReply', 'day'), chart('firstReply', 'teammate', 'table'),
    chart('officeFirstReply'), chart('officeFollowup'),
  ] },
  { id: 'resolution', name: 'Effectiveness', charts: [
    chart('closed'), chart('closeRate'), chart('resolveTime'), chart('reopens', 'day'), chart('closed', 'teammate', 'table'),
    chart('officeClose'), chart('firstContact'), chart('trackedReassignments'), chart('assignedWorking', 'teammate', 'table'),
  ] },
  { id: 'team-inbox', name: 'Team inbox performance', charts: [
    chart('assignedWorking', 'team', 'table'), chart('teamToReply', 'team', 'table'), chart('teamToClose', 'team', 'table'),
    chart('trackedReplies', 'team', 'table'), chart('trackedNotes', 'team', 'table'),
  ] },
  { id: 'teammates', name: 'Teammate performance', charts: [
    chart('replies', 'teammate', 'table'), chart('closed', 'teammate', 'table'), chart('firstReply', 'teammate', 'table'), chart('notes', 'teammate', 'table'),
    chart('assignedWorking', 'teammate', 'table'), chart('assignedToReply', 'teammate', 'table'), chart('assignedToClose', 'teammate', 'table'),
  ] },
  { id: 'satisfaction', name: 'Customer satisfaction', charts: [
    chart('csat'), chart('ratings'), chart('averageRating'), chart('csat', 'week'), chart('csat', 'teammate', 'table'),
  ] },
  { id: 'targets', name: 'Response targets', charts: [chart('sla'), chart('sla', 'day'), chart('sla', 'teammate', 'table')] },
  { id: 'service-levels', name: 'Service levels', charts: [
    chart('slaBreaches'), chart('slaMet'), chart('slaBreaches', 'slaPolicy', 'table'),
    chart('slaBreaches', 'slaTarget', 'table'), chart('slaMet', 'slaPolicy', 'table'),
  ] },
];
