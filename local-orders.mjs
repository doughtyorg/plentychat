import { randomBytes } from 'node:crypto';
import { mapInOrder } from './in-order.mjs';

export const replacementReasons = {
  damaged: 'Damaged or defective item',
  incorrect: 'Incorrect item received',
  missing: 'Missing item',
  other: 'Other issue',
};
const payments = new Set(['pending', 'paid', 'refunded']);
const fulfillments = new Set(['unfulfilled', 'fulfilled', 'partially_fulfilled']);
const currencies = new Set(['USD', 'EUR', 'GBP', 'CAD', 'AUD']);
const numberPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const requestPattern = /^[A-Za-z0-9_-]{16,80}$/;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function label(value, max, field) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    fail(400, 'Enter ' + field + ' of up to ' + max + ' characters.');
  return value.trim();
}

function money(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 100_000_000)
    fail(400, 'Enter a valid price.');
  return value;
}

const quantity = value => Number.isSafeInteger(value) && value >= 1 && value <= 1000;
const total = items => items.reduce((sum, item) => sum + item.quantity * item.priceCents, 0);

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 */
export function openLocalOrders(db, audit) {
  const fields = `id,number,shop,currency,payment,fulfillment,items,shipping_cents AS shippingCents,
    tax_cents AS taxCents,created_at AS createdAt`;
  const originalOrders = db.prepare(`SELECT ${fields} FROM local_orders
    WHERE workspace_id=? AND contact_id=? AND replacement_of IS NULL ORDER BY id DESC LIMIT 25`);
  const original = db.prepare(`SELECT ${fields} FROM local_orders
    WHERE workspace_id=? AND contact_id=? AND id=? AND replacement_of IS NULL`);
  const replacements = db.prepare(`SELECT ${fields}, reason FROM local_orders WHERE workspace_id=? AND replacement_of=? ORDER BY id DESC`);
  const getRequest = db.prepare(`SELECT id,number,contact_id AS contactId,replacement_of AS originalId,actor_id AS actorId,reason,items
    FROM local_orders WHERE workspace_id=? AND request_id=?`);
  const insert = db.prepare(`INSERT INTO local_orders(workspace_id,contact_id,number,shop,currency,payment,fulfillment,
    items,shipping_cents,tax_cents,created_at,replacement_of,reason,request_id,actor_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`);
  const collision = db.prepare('SELECT 1 FROM local_orders WHERE workspace_id=? AND number=?');
  const anyOrder = db.prepare('SELECT 1 FROM local_orders WHERE workspace_id=? LIMIT 1');
  const setting = db.prepare('SELECT replacements_enabled AS enabled FROM local_order_settings WHERE workspace_id=?');
  const set = db.prepare(`INSERT INTO local_order_settings(workspace_id,replacements_enabled) VALUES(?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET replacements_enabled=excluded.replacements_enabled`);

  const enabled = async workspace => Boolean((await setting.get(workspace))?.enabled);
  const hasOrders = async workspace => Boolean((await anyOrder.get(workspace)));
  const expand = row => {
    const items = JSON.parse(row.items);
    const subtotalCents = total(items);
    return { ...row, items, subtotalCents, totalCents: subtotalCents + row.shippingCents + row.taxCents };
  };
  async function withAvailability(workspace, row) {
    const order = expand(row);
    const children = (await replacements.all(workspace, order.id)).map(row => ({ ...expand(row), reasonLabel: replacementReasons[row.reason] }));
    const used = new Map();
    for (const child of children) for (const item of child.items)
      used.set(item.id, (used.get(item.id) ?? 0) + item.quantity);
    const remaining = order.items.map(item => ({ ...item, remaining: item.quantity - (used.get(item.id) ?? 0) }));
    return { ...order, items: remaining, replacements: children };
  }

  async function card(workspace, contact, owner) {
    const rows = await originalOrders.all(workspace, contact);
    if (!owner && !rows.length) return null;
    const replacementsEnabled = owner && (await enabled(workspace));
    const orders = (await mapInOrder(rows, async row => {
      const order = await withAvailability(workspace, row);
      return { ...order, canReplace: replacementsEnabled && order.items.some(item => item.remaining > 0) };
    }));
    return { canManage: owner, replacementsEnabled, orders, ...(owner && { replacementReasons }) };
  }

  async function configure(workspace, actor, input) {
    if (typeof input?.enabled !== 'boolean') fail(400, 'Choose whether to enable replacement requests.');
    if ((await enabled(workspace)) !== input.enabled) {
      await set.run(workspace, Number(input.enabled));
      await audit(workspace, actor, input.enabled ? 'Enabled local order replacements' : 'Disabled local order replacements', 'Local orders', '');
    }
  }

  async function create(workspace, contact, actor, input, now) {
    const { number, currency, payment, fulfillment, items } = input ?? {};
    if (typeof number !== 'string' || !numberPattern.test(number) || /^rpl-/i.test(number))
      fail(400, 'Use an order number with letters, digits, hyphens or underscores.');
    if (!currencies.has(currency) || !payments.has(payment) || !fulfillments.has(fulfillment))
      fail(400, 'Choose a supported currency, payment status and fulfillment status.');
    const shop = label(input.shop, 80, 'a store name');
    const shipping = money(input.shippingCents ?? 0);
    const tax = money(input.taxCents ?? 0);
    if (!Array.isArray(items) || !items.length || items.length > 20)
      fail(400, 'Add between one and twenty order items.');
    const lines = items.map((item, index) => {
      if (!quantity(item?.quantity)) fail(400, 'Choose a quantity from 1 to 1,000 for each item.');
      return { id: index + 1, name: label(item.name, 100, 'an item name'), quantity: item.quantity, priceCents: money(item.priceCents) };
    });
    if ((await collision.get(workspace, number))) fail(409, 'That order number is already in this workspace.');
    const { id } = await insert.get(workspace, contact, number, shop, currency, payment, fulfillment, JSON.stringify(lines),
      shipping, tax, now, null, null, null, actor);
    await audit(workspace, actor, 'Recorded local order', 'Order ' + number, '');
    return { id, number };
  }

  async function replace(workspace, contact, actor, thread, id, input, now) {
    const order = await original.get(workspace, contact, id);
    if (!order) fail(404, 'This order is unavailable on the selected conversation.');
    const { reason, requestId, items } = input ?? {};
    if (typeof reason !== 'string' || !Object.hasOwn(replacementReasons, reason))
      fail(400, 'Choose a replacement reason.');
    if (typeof requestId !== 'string' || !requestPattern.test(requestId))
      fail(400, 'Reopen the order before requesting a replacement.');
    if (!Array.isArray(items) || !items.length || items.length > 20 ||
        items.some(item => !Number.isSafeInteger(item?.id) || !quantity(item?.quantity)) ||
        new Set(items.map(item => item.id)).size !== items.length)
      fail(400, 'Choose quantities for one or more order items.');
    const requested = new Map(items.map(item => [item.id, item.quantity]));
    const existing = await getRequest.get(workspace, requestId);
    if (existing) {
      const previous = JSON.parse(existing.items);
      if (existing.contactId !== contact || existing.originalId !== id || existing.actorId !== actor || existing.reason !== reason ||
          requested.size !== previous.length || previous.some(item => requested.get(item.id) !== item.quantity))
        fail(409, 'This replacement request identifier is already in use.');
      return { id: existing.id, number: existing.number, repeated: true };
    }
    if (!(await enabled(workspace))) fail(403, 'Replacement requests are disabled for this workspace.');
    const available = (await withAvailability(workspace, order)).items;
    const lines = available.filter(item => requested.has(item.id)).map(item => {
      const count = requested.get(item.id);
      if (count > item.remaining) fail(409, 'A selected quantity exceeds the remaining units.');
      return { id: item.id, name: item.name, quantity: count, priceCents: 0 };
    });
    if (lines.length !== requested.size) fail(400, 'Select items from this order.');
    const number = 'RPL-' + randomBytes(8).toString('hex').toUpperCase();
    const { id: replacement } = await insert.get(workspace, contact, number, order.shop, order.currency, 'paid', 'unfulfilled',
      JSON.stringify(lines), 0, 0, now, id, reason, requestId, actor);
    await audit(workspace, actor, 'Created local order replacement', 'Order ' + order.number,
      number + ' · ' + replacementReasons[reason] + ' · ' + lines.reduce((units, item) => units + item.quantity, 0) +
      ' unit(s) · Conversation #' + thread);
    return { id: replacement, number, repeated: false };
  }

  return { card, configure, create, replace, hasOrders };
}
