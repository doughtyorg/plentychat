const defaults = { cards: false, socialSecurity: false, rules: [] };
const substitute = '[REDACTED]';
const renderedMask = /(\[REDACTED\]|\[CARD •••• \d{4}\])/g;
const cardCandidate = /(?<!\d)(?<!\d[ -])(?:\d[ -]?){14,15}\d(?![ -]?\d)/g;
const socialSecurity = /\b(?:\d{3}-\d{2}-\d{4}|\d{9})\b/g;

function luhn(digits) {
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    let value = Number(digits[i]);
    if ((digits.length - 1 - i) % 2) value *= 2;
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}

function masksFor(policy) {
  const detectors = policy.rules.filter(rule => rule.enabled).map(({ type, value }) => {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const prefix = type === 'prefix' ? value.length : 0;
    const pattern = new RegExp(escaped + (prefix ? '[A-Za-z0-9._-]+' : ''), 'gu');
    return { pattern, prefix, replacement: () => substitute };
  });
  if (policy.socialSecurity) detectors.push({ pattern: socialSecurity, prefix: 0, replacement: () => substitute });
  if (policy.cards) detectors.push({ pattern: cardCandidate, prefix: 0, replacement: value => {
    const digits = value.replace(/[^0-9]/g, '');
    return luhn(digits) ? `[CARD •••• ${digits.slice(-4)}]` : null;
  } });
  return detectors;
}

function replaceMatches(text, detectors) {
  const matches = [];
  for (const { pattern, prefix, replacement } of detectors) {
    for (const match of text.matchAll(pattern)) {
      const mask = replacement(match[0]);
      if (mask) matches.push({ start: match.index + prefix, end: match.index + match[0].length, mask });
    }
  }
  matches.sort((a, b) => a.start - b.start || b.end - a.end);
  const ranges = [];
  for (const match of matches) {
    const previous = ranges.at(-1);
    if (previous && match.start < previous.end) {
      previous.end = Math.max(previous.end, match.end);
      previous.mask = substitute;
    } else ranges.push(match);
  }
  const pieces = [];
  let position = 0;
  for (const { start, end, mask } of ranges) {
    pieces.push(text.slice(position, start), mask);
    position = end;
  }
  return pieces.join('') + text.slice(position);
}

function checked({ cards, socialSecurity, rules }) {
  if (typeof cards !== 'boolean' || typeof socialSecurity !== 'boolean' || !Array.isArray(rules) || rules.length > 10)
    throw Object.assign(new Error('Choose enabled protections and up to ten custom rules.'), { status: 400 });
  const result = rules.map(rule => {
    const { name, type, value, enabled } = rule ?? {};
    if (typeof name !== 'string' || !name.trim() || name.length > 100 || !['literal', 'prefix'].includes(type)
        || typeof value !== 'string' || !value.trim() || value.length > 120 || typeof enabled !== 'boolean')
      throw Object.assign(new Error('Give each custom rule a name, a matching term, and a rule type.'), { status: 400 });
    return { name: name.trim(), type, value, enabled };
  });
  return { cards, socialSecurity, rules: result };
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openConversationRedaction(db, transaction, audit) {
  const get = db.prepare('SELECT policy FROM conversation_redaction_policies WHERE workspace_id = ?');
  const put = db.prepare(`INSERT INTO conversation_redaction_policies(workspace_id, policy) VALUES (?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET policy = excluded.policy`);
  const cache = new Map();

  async function setting(workspace) {
    const serialized = (await get.get(workspace))?.policy;
    if (!serialized) return { policy: defaults, detectors: [] };
    const current = cache.get(workspace);
    if (current?.serialized === serialized) return current;
    const policy = JSON.parse(serialized);
    const entry = { serialized, policy, detectors: masksFor(policy) };
    cache.set(workspace, entry);
    return entry;
  }

  async function save(workspace, actor, input) {
    const policy = checked(input);
    return transaction(async () => {
      const serialized = JSON.stringify(policy);
      if ((await setting(workspace)).serialized === serialized) return policy;
      await put.run(workspace, serialized);
      await audit(workspace, actor, 'Changed conversation redaction rules', 'Workspace security',
        `${policy.rules.filter(rule => rule.enabled).length} custom rules enabled`);
      return policy;
    });
  }

  return {
    read: async workspace => (await setting(workspace)).policy,
    save,
    async text(workspace, value) {
      const { detectors } = await setting(workspace);
      if (!detectors.length || !value) return value;
      return value.split(renderedMask).map((part, index) => index % 2 ? part : replaceMatches(part, detectors)).join('');
    },
  };
}
