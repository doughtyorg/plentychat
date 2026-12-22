import { createHash, randomBytes } from 'node:crypto';
import { mapInOrder } from './in-order.mjs';

const confirmationLifetime = 10 * 60 * 1000;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const command = /^confirm [0-9a-f]{8}$/i;
const invalid = message => { throw Object.assign(new Error(message), { status: 400 }); };

// A binding constrains a proposed input to an actual API result in this turn.
// Multiple alternatives for the same input allow different lookup routes.
/**
 * @param {(...args: any[]) => Promise<any>} findSource
 */
export async function parseResultBindings(raw, schema, findSource) {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > 16) invalid('Use up to 16 result bindings.');
  return (await mapInOrder(raw, async binding => {
    if (!binding || typeof binding !== 'object') invalid('Check each result binding.');
    const { input, action, path, when = {} } = binding;
    const source = typeof action === 'string' && (await findSource(action));
    if (!source || source.kind !== 'http' || source.httpMethod !== 'GET') invalid('Choose an existing GET action as the lookup.');
    if (!schema.required.includes(input)) invalid('A bound input must be required.');
    if (typeof path !== 'string' || !/^[\w-]+(?:\.[\w-]+){0,19}$/.test(path) || path.length > 200) invalid('Enter a lookup result path.');
    if (!when || typeof when !== 'object' || Array.isArray(when) ||
        Object.entries(when).some(([k,v]) => !Object.hasOwn(JSON.parse(source.inputSchemaJson).properties, k) ||
          !['string','number','boolean'].includes(typeof v) || String(v).length > 200)) invalid('Check the lookup input filter.');
    return { input, action, path, when };
  }));
}

export function checkBindings(bindings, args, results, extract) {
  for (const key of new Set(bindings.map(b => b.input))) {
    const options = bindings.filter(b => b.input === key);
    const matches = options.some(b => results?.some(r => {
      if (r.name !== b.action || !Object.entries(b.when).every(([k,v]) => r.args[k] === v)) return false;
      const value = extract(r.output, b.path);
      return ['string','number','boolean'].includes(typeof value) && String(value) === String(args[key]);
    }));
    if (!matches) invalid('Look up ' + key + ' using ' + options.map(b => b.action + ' → ' + b.path).join(' or ') + ' in this turn first. Do not guess.');
  }
}

function reviewText(action, args, code) {
  const singleLine = s => String(s).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
  const lines = [singleLine(action.label || action.name), singleLine(action.confirmationText)];
  for (const [key,value] of Object.entries(args)) lines.push(key.replaceAll('_', ' ') + ': ' + (singleLine(value) || '(empty)'));
  lines.push('Reply “Confirm ' + code + '” within 10 minutes to proceed. Any other reply discards this request.');
  const prompt = lines.filter(Boolean).join('\n');
  if (prompt.length > 3800) invalid('Too much information for a single confirmation. Ask for a smaller change.');
  return prompt;
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openActionTurns(db) {
  // Proposals are deliberately ephemeral. Restarts and edits require a fresh review.
  const pending = new Map();
  const liveMessage = `m.sender IN ('customer', 'agent') AND NOT EXISTS (
    SELECT 1 FROM historical_messages h WHERE h.message_id = m.id
  )`;
  const current = db.prepare(
    "SELECT p.external_id AS externalId FROM conversations c JOIN contacts p ON p.id=c.contact_id AND p.workspace_id=c.workspace_id " +
    "JOIN ai_agents a ON a.id=c.ai_agent_id AND a.workspace_id=c.workspace_id " +
    "WHERE c.workspace_id=? AND c.id=? AND p.id=? AND p.archived_at IS NULL AND c.ai_state='active' AND a.status='live' " +
    `AND ?=(SELECT MAX(m.id) FROM messages m WHERE m.conversation_id=c.id AND ${liveMessage})`
  );
  const previous = db.prepare(`SELECT m.id, m.sender, m.body FROM messages m
    WHERE m.conversation_id=? AND ${liveMessage} ORDER BY m.id DESC LIMIT 3`);
  const procedure = db.prepare('SELECT 1 FROM ai_procedures WHERE workspace_id=? AND agent_id=? AND id=? AND enabled=1');

  async function begin({ workspaceId, contactId, conversationId, messageId, verifyContact, guest = false, activeProcedures = [], preview = null }) {
    const key = [workspaceId, contactId, conversationId].join('/');
    const matches = async action => !action.procedureId || (activeProcedures.some(p => p.id === action.procedureId) &&
      !!(await procedure.get(workspaceId, action.agentId, action.procedureId)));
    if (preview) {
      // An owner's Playground test as a signed-in customer. Lookups run for that customer.
      // A change stops at its review: nothing is stored, so no reply can ever confirm it.
      const turn = { workspaceId, contactId, conversationId, preview: true, userId: () => preview.userId, live: () => null,
        matches, results: [], privateTools: new Set() };
      turn.propose = (action, args) => {
        const lines = reviewText(action, args, 'preview').split('\n').slice(0, -1);
        turn.notice = [...lines, 'Playground preview: the customer would confirm this review in Messenger. Nothing was changed.'].join('\n');
      };
      return turn;
    }
    const live = async () => messageId && (await current.get(workspaceId, conversationId, contactId, messageId));
    const userId = async () => {
      const row = await live();
      return row && (await verifyContact?.()) === contactId ? row.externalId : null;
    };
    const turn = { workspaceId, contactId, conversationId, guest, userId, live, matches, results: [], privateTools: new Set() };
    if (!(await live())) return turn;
    const prior = pending.get(key);
    pending.delete(key);
    const [customer, prompt, original] = await previous.all(conversationId);
    const text = customer?.body?.trim() || '';
    if (customer?.sender === 'customer' && command.test(text)) {
      if (prior && prior.expires > Date.now() && prior.code === text.slice(8).toLowerCase() &&
          original?.id === prior.messageId && prompt?.sender === 'agent' && prompt.body === prior.prompt &&
          prior.userId === (await userId())) {
        turn.approval = prior;
      } else {
        turn.notice = 'That confirmation is no longer valid. No action was taken. Please request a new review.';
      }
    }

    turn.propose = async (action, args) => {
      if (!(await live())) invalid('Open the active Messenger conversation to confirm this action.');
      const code = randomBytes(4).toString('hex');
      const prompt = reviewText(action, args, code);
      const entry = { code, prompt, args, messageId, userId: await userId(), name: action.name,
        version: digest(action), expires: Date.now() + confirmationLifetime };
      if (pending.size >= 1000) pending.delete(pending.keys().next().value);
      pending.set(key, entry);
      setTimeout(() => {
        if (pending.get(key) === entry) pending.delete(key);
      }, confirmationLifetime).unref();
      turn.notice = prompt;
    };
    turn.consume = async (action, args) => {
      const entry = turn.approval;
      turn.approval = null;
      if (!entry || entry.version !== digest(action) || !(await live()) || entry.expires <= Date.now() ||
          entry.userId !== (await userId()) || digest(entry.args) !== digest(args)) {
        turn.notice = 'This action changed or expired. No change was made. Please request a new review.';
        invalid(turn.notice);
      }
    };
    return turn;
  }
  return { begin };
}
