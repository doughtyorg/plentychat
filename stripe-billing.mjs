// Sells the Pro plan through Stripe Checkout and lets owners manage it in Stripe's customer portal.
// Set SUPPORT_STRIPE_SECRET_KEY, SUPPORT_STRIPE_WEBHOOK_SECRET and SUPPORT_STRIPE_PRO_PRICE_ID (the $49/month price).
// Until all three are set, upgrades are off and the webhook answers 404. Nothing here throws on boot: setting the
// secrets one at a time restarts the server with some of them missing.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const toleranceSeconds = 300;
export const checkoutSessionPattern = /^cs_[A-Za-z0-9_]{8,250}$/;
const subscriptionPattern = /^sub_[A-Za-z0-9_]{8,250}$/;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

// Stripe's form encoding: nested objects and arrays become bracketed keys such as line_items[0][price].
function encode(params, prefix = '', out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) value.forEach((item, index) => item && typeof item === 'object'
      ? encode(item, `${name}[${index}]`, out) : out.append(`${name}[${index}]`, String(item)));
    else if (typeof value === 'object') encode(value, name, out);
    else out.append(name, String(value));
  }
  return out;
}

export function configureStripe(env = {}, { fetch: send = globalThis.fetch, log = console } = {}) {
  const value = name => typeof env[name] === 'string' ? env[name].trim() : '';
  // Tests point Stripe at a local stub: only outside production, and only at a loopback address.
  const stub = env.NODE_ENV === 'production' ? '' : value('SUPPORT_STRIPE_API_BASE');
  const base = /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(stub) ? stub : 'https://api.stripe.com';
  const secretKey = value('SUPPORT_STRIPE_SECRET_KEY');
  const webhookSecret = value('SUPPORT_STRIPE_WEBHOOK_SECRET');
  const priceId = value('SUPPORT_STRIPE_PRO_PRICE_ID');
  if (!secretKey && !webhookSecret && !priceId) return null;
  const problems = [
    !/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(secretKey) && 'SUPPORT_STRIPE_SECRET_KEY (sk_… or rk_…)',
    !/^whsec_[A-Za-z0-9+/=]+$/.test(webhookSecret) && 'SUPPORT_STRIPE_WEBHOOK_SECRET (whsec_…)',
    !/^price_[A-Za-z0-9]+$/.test(priceId) && 'SUPPORT_STRIPE_PRO_PRICE_ID (price_…)',
  ].filter(Boolean);
  if (problems.length) {
    log.warn(`Stripe billing is off: set ${problems.join(', ')}.`);
    return null;
  }

  const sellsPro = subscription => Boolean(subscription?.items?.data?.some(item => item?.price?.id === priceId));

  async function call(method, path, params, idempotencyKey) {
    const query = method === 'GET' && params ? '?' + encode(params) : '';
    const body = method === 'POST' && params ? encode(params).toString() : undefined;
    let response;
    try {
      response = await send(base + path + query, {
        method, body, signal: AbortSignal.timeout(20_000),
        headers: { Authorization: 'Bearer ' + secretKey, ...(body !== undefined && { 'Content-Type': 'application/x-www-form-urlencoded' }),
          ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }) },
      });
    } catch {
      fail(502, 'Stripe could not be reached. Try again in a moment.');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      log.warn(`Stripe ${method} ${path} answered ${response.status}: ${data?.error?.message ?? 'no message'}`);
      throw Object.assign(new Error('Stripe could not complete the request. Try again in a moment.'), { status: 502, stripeStatus: response.status });
    }
    return data;
  }

  return {
    priceId,
    // A retry of the same request gets the same customer. The key covers the server and every parameter, so another
    // PlentyChat server on the same Stripe account, or a changed email or name, never reuses it.
    // `license` is a self-hosted server's license (pro-licenses.mjs), in place of a workspace here.
    /** @param {{ workspaceId?: number, license?: string, email?: string, name?: string, origin: string }} options */
    async createCustomer({ workspaceId, license, email, name, origin }) {
      const params = { email: email || undefined, name, metadata: { workspace_id: workspaceId, bettercom_origin: origin, self_hosted_license: license } };
      const key = createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 40);
      return call('POST', '/v1/customers', params, `bettercom-customer-${key}`);
    },
    // The customer's Pro subscriptions, newest first.
    async proSubscriptions(customer) {
      const list = await call('GET', '/v1/subscriptions', { customer, status: 'all', limit: 20 });
      return (list?.data ?? []).filter(sellsPro);
    },
    // Ends the customer's other open Checkout pages, so a second tab can't buy Pro twice.
    async expireOpenCheckouts(customer) {
      const list = await call('GET', '/v1/checkout/sessions', { customer, status: 'open', limit: 20 });
      for (const session of list?.data ?? []) {
        if (checkoutSessionPattern.test(session?.id ?? '')) await call('POST', `/v1/checkout/sessions/${session.id}/expire`);
      }
    },
    /** @param {{ customer: string, workspaceId?: number, license?: string, successUrl: string, cancelUrl: string }} options */
    async createCheckout({ customer, workspaceId, license, successUrl, cancelUrl }) {
      const metadata = license ? { self_hosted_license: license } : { workspace_id: workspaceId };
      return call('POST', '/v1/checkout/sessions', {
        mode: 'subscription', customer, client_reference_id: license ?? workspaceId,
        line_items: [{ price: priceId, quantity: 1 }],
        metadata, subscription_data: { metadata },
        allow_promotion_codes: true, success_url: successUrl, cancel_url: cancelUrl,
      });
    },
    async retrieveCheckout(id) {
      if (!checkoutSessionPattern.test(id)) fail(400, 'This checkout link is not valid.');
      return call('GET', `/v1/checkout/sessions/${id}`);
    },
    async retrieveSubscription(id) {
      if (!subscriptionPattern.test(id)) fail(400, 'Stripe sent an unexpected subscription.');
      return call('GET', `/v1/subscriptions/${id}`);
    },
    async createPortal({ customer, returnUrl }) {
      return call('POST', '/v1/billing_portal/sessions', { customer, return_url: returnUrl });
    },
    // True when the subscription is for PlentyChat Pro, not some other product sold from the same Stripe account.
    sellsPro,
    // Checks the Stripe-Signature header against the raw request body and returns the parsed event.
    verify(raw, header, now = Date.now()) {
      const pairs = String(header ?? '').split(',').map(part => {
        const at = part.indexOf('=');
        return at < 0 ? [part.trim(), ''] : [part.slice(0, at).trim(), part.slice(at + 1).trim()];
      });
      const timestamp = Number(pairs.find(([key]) => key === 't')?.[1]);
      const signatures = pairs.filter(([key, sig]) => key === 'v1' && /^[0-9a-f]{64}$/.test(sig)).map(([, sig]) => Buffer.from(sig, 'hex'));
      if (!Number.isSafeInteger(timestamp) || !signatures.length) fail(400, 'Missing Stripe signature.');
      if (Math.abs(now / 1000 - timestamp) > toleranceSeconds) fail(400, 'The Stripe signature is too old.');
      const expected = createHmac('sha256', webhookSecret).update(`${timestamp}.`).update(raw).digest();
      if (!signatures.some(signature => timingSafeEqual(signature, expected))) fail(400, 'The Stripe signature does not match.');
      try {
        return JSON.parse(raw.toString('utf8'));
      } catch {
        fail(400, 'Invalid JSON.');
      }
    },
  };
}
