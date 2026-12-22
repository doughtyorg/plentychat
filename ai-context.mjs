import { mapInOrder } from './in-order.mjs';
const MAX_CONTEXT_CHARS = 2800;

function formatOrderCents(cents, currency = 'USD') {
  if (!Number.isFinite(cents)) return '';
  return `${(cents / 100).toFixed(2)} ${currency}`;
}

function formatEventMeta(rawMeta) {
  if (!rawMeta) return '';
  let parsed;
  try {
    parsed = typeof rawMeta === 'string' ? JSON.parse(rawMeta) : rawMeta;
  } catch {
    return '';
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
  const parts = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (v == null || v === '') continue;
    const text = typeof v === 'object' ? (v.value ?? (v.amount != null ? `${v.amount} ${v.currency || ''}`.trim() : JSON.stringify(v))) : String(v);
    if (text) parts.push(`${k}=${text.slice(0, 60)}`);
    if (parts.length >= 4) break;
  }
  return parts.length ? ` (${parts.join(', ')})` : '';
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {{ contacts: ReturnType<typeof import('./contacts.mjs').openContacts>, localOrders: ReturnType<typeof import('./local-orders.mjs').openLocalOrders>, customObjects: ReturnType<typeof import('./custom-objects.mjs').openCustomObjects>, officeHours: ReturnType<typeof import('./office-hours.mjs').openOfficeHours>, conversationRedaction: ReturnType<typeof import('./conversation-redaction.mjs').openConversationRedaction> }} options1
 */
export function createAiCustomerContext(db, {
  contacts,
  localOrders,
  customObjects,
  officeHours,
  conversationRedaction,
}) {
  const recentEventsStmt = db.prepare(`
    SELECT event_name AS name, occurred_at AS occurredAt, metadata
    FROM contact_events
    WHERE workspace_id = ? AND contact_id = ?
    ORDER BY occurred_at DESC, id DESC
    LIMIT 8
  `);

  const sharedTicketsStmt = db.prepare(`
    SELECT t.id, t.title, t.state, t.created_at AS createdAt
    FROM tickets t
    JOIN ticket_types tt ON tt.id = t.type_id AND tt.workspace_id = t.workspace_id
    WHERE t.workspace_id = ? AND t.contact_id = ? AND t.visibility = 'shared' AND tt.category = 'customer'
    ORDER BY t.id DESC
    LIMIT 3
  `);

  const previousConversationsStmt = db.prepare(`
    SELECT
      c.id,
      c.subject,
      c.status,
      c.updated_at AS updatedAt,
      (
        SELECT body
        FROM messages m
        WHERE m.conversation_id = c.id
          AND m.sender IN ('customer', 'agent')
          AND TRIM(m.body) <> ''
        ORDER BY m.id DESC
        LIMIT 1
      ) AS lastMessage
    FROM conversations c
    WHERE c.workspace_id = ? AND c.contact_id = ? AND (? IS NULL OR c.id <> ?)
      AND (? = 0 OR (c.channel = 'chat' AND c.relay_channel IS NULL))
    ORDER BY c.updated_at DESC, c.id DESC
    LIMIT 3
  `);

  async function redact(workspaceId, value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    return conversationRedaction ? conversationRedaction.text(workspaceId, raw) : raw;
  }

  // guest: the visitor isn't signed in, so nobody has checked that the contact's address is theirs. They get only what
  // they can already see in the Messenger: the name and address they typed, and their own chats.
  // fields: the contact fields the agent's settings chose, in order. Without a choice, the first 10 with a value.
  async function buildContextBrief(workspaceId, { contactId = null, conversationId = null, handoffTeamId = null, fields = [], guest = false, now = Date.now() } = {}) {
    const sections = [];

    if (contactId) {
      const profile = await contacts?.profile(workspaceId, contactId);
      if (profile) {
        const contactLines = [];
        if (profile.name) contactLines.push(`Name: ${await redact(workspaceId, profile.name)}`);
        if (profile.email) contactLines.push(`Email: ${await redact(workspaceId, profile.email)}`);
        if (profile.store && !guest) contactLines.push(`Store: ${await redact(workspaceId, profile.store)}`);

        const companies = !guest && Array.isArray(profile.metadata?.companies)
          ? profile.metadata.companies.map(c => (typeof c === 'string' ? c : c?.name)).filter(Boolean)
          : [];
        if (companies.length) contactLines.push(`Companies: ${await redact(workspaceId, companies.join(', '))}`);

        const all = !guest && Array.isArray(profile.attributes) ? profile.attributes : [];
        const filled = all.filter(a => a.value != null && a.value !== '' && (!Array.isArray(a.value) || a.value.length > 0));
        // Chosen fields that were archived since don't count: with none left, the first 10 with a value.
        const chosen = fields.filter(id => all.some(a => a.id === id));
        const attrs = chosen.length
          ? chosen.map(id => filled.find(a => a.id === id)).filter(Boolean)
          : filled.slice(0, 10);
        if (attrs.length) {
          const attrStr = attrs
            .map(a => `${a.label || a.key}: ${Array.isArray(a.value) ? a.value.join(', ') : a.value}`)
            .join('; ');
          contactLines.push(`Attributes: ${await redact(workspaceId, attrStr)}`);
        }

        if (contactLines.length) {
          sections.push(`Customer profile:\n- ${contactLines.join('\n- ')}`);
        }

        const events = guest ? [] : await recentEventsStmt.all(workspaceId, contactId);
        if (events.length) {
          const lines = (await mapInOrder(events, async ev => {
            const dateStr = Number.isFinite(ev.occurredAt) ? new Date(ev.occurredAt * 1000).toISOString().slice(0, 10) : '';
            const meta = await redact(workspaceId, formatEventMeta(ev.metadata));
            return `${ev.name}${dateStr ? ` (${dateStr})` : ''}${meta}`;
          }));
          sections.push(`Recent customer activity:\n- ${lines.join('\n- ')}`);
        }

        const orderCard = guest ? null : await localOrders?.card(workspaceId, contactId, false);
        if (orderCard?.orders?.length) {
          const lines = (await mapInOrder(orderCard.orders.slice(0, 5), async o => {
            const itemDesc = (o.items || []).slice(0, 3).map(it => `${it.quantity}x ${it.name}`).join(', ');
            const total = formatOrderCents(o.totalCents, o.currency);
            const rpl = o.replacements?.length ? ` · ${o.replacements.length} replacement(s)` : '';
            return `#${o.number} (${o.shop}) · payment: ${o.payment}, fulfillment: ${o.fulfillment}${total ? `, total: ${total}` : ''}${itemDesc ? ` · items: ${await redact(workspaceId, itemDesc)}` : ''}${rpl}`;
          }));
          sections.push(`Customer orders:\n- ${lines.join('\n- ')}`);
        }

        const customInbox = guest ? null : await customObjects?.inInbox(workspaceId, contactId);
        if (customInbox?.records?.length) {
          const lines = (await mapInOrder(customInbox.records.slice(0, 5), async rec => {
            const vals = Object.entries(rec.fieldValues || {})
              .filter(([, v]) => v != null && v !== '')
              .slice(0, 5)
              .map(([k, v]) => `${k}=${v}`)
              .join(', ');
            return `${rec.typeName}: ${await redact(workspaceId, rec.title)}${vals ? ` (${await redact(workspaceId, vals)})` : ''}`;
          }));
          sections.push(`Custom records:\n- ${lines.join('\n- ')}`);
        }

        const tickets = guest ? [] : await sharedTicketsStmt.all(workspaceId, contactId);
        if (tickets.length) {
          const lines = (await mapInOrder(tickets, async t => `#${t.id} [${t.state}] ${await redact(workspaceId, t.title)}`));
          sections.push(`Customer tickets:\n- ${lines.join('\n- ')}`);
        }

        const prevConvs = await previousConversationsStmt.all(workspaceId, contactId, conversationId, conversationId, guest ? 1 : 0);
        if (prevConvs.length) {
          const lines = (await mapInOrder(prevConvs, async c => {
            const dateStr = (c.updatedAt || '').slice(0, 10);
            const snippet = c.lastMessage ? (await redact(workspaceId, c.lastMessage)).replace(/\s+/g, ' ').slice(0, 160) : '';
            return `[${c.status}${dateStr ? ` · ${dateStr}` : ''}] ${await redact(workspaceId, c.subject || 'Conversation')}${snippet ? `: "${snippet}"` : ''}`;
          }));
          sections.push(`Previous conversations:\n- ${lines.join('\n- ')}`);
        }
      }
    }

    const hours = await officeHours?.expectation(workspaceId, handoffTeamId || 0, now);
    if (hours) {
      if (hours.nextOpening) {
        const ooo = hours.outOfOfficeMessage ? ` Notice: ${await redact(workspaceId, hours.outOfOfficeMessage)}` : '';
        sections.push(`Human support availability:\n- Human team is currently offline; next opening: ${hours.nextOpening}.${ooo}`);
      } else {
        sections.push(`Human support availability:\n- Human team is currently online (expected reply time: ~${hours.expectedMinutes} minutes).`);
      }
    }

    if (!sections.length) return '';
    return sections.join('\n\n').slice(0, MAX_CONTEXT_CHARS);
  }

  return { buildContextBrief };
}
