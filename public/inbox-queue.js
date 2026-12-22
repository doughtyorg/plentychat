export const inboxPriorities = { none: 'None', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
export const noteReactions = { '👍': 'Thumbs up', '❤️': 'Heart', '🙌': 'Raised hands' };

export function teamMention(team) {
  const slug = team.name.normalize('NFKD').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 45);
  return `team:${slug || 'inbox'}-${team.id}`;
}

function compareTimestamp(a, b) {
  return a > b ? 1 : a < b ? -1 : 0;
}

export function compareInboxRows(a, b, sort) {
  const newest = compareTimestamp(b.updatedAt, a.updatedAt) || b.id - a.id;
  if (sort === 'oldest') return -newest;
  if (sort === 'started-oldest' || sort === 'started-newest') {
    const started = compareTimestamp(a.startedAt, b.startedAt);
    return (sort === 'started-newest' ? -started : started) || newest;
  }
  if (sort === 'priority-highest' || sort === 'priority-lowest') {
    const values = Object.keys(inboxPriorities);
    const rank = values.indexOf(a.priority) - values.indexOf(b.priority);
    return (sort === 'priority-highest' ? -rank : rank) || newest;
  }
  if (sort === 'wait-longest' || sort === 'wait-shortest') {
    if (!a.waitSince || !b.waitSince) return Number(!a.waitSince) - Number(!b.waitSince) || newest;
    const waiting = compareTimestamp(a.waitSince, b.waitSince);
    return (sort === 'wait-shortest' ? -waiting : waiting) || newest;
  }
  return newest;
}
