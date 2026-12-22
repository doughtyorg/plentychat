import { showSettingsEditor } from './workspace-settings.js';
import { escapeHTML } from './article-content.js';

function currency(minor, code) {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: code, currencyDisplay: 'code' }).format(minor / 100);
}

function parseAmount(value) {
  const parts = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!parts) throw new Error('Enter an amount such as 49.00.');
  return Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0'));
}

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const monthDate = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const displayDate = timestamp => date.format(new Date(timestamp));
const monthly = minor => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 0 }).format(minor / 100) + '/month';

// Back from Stripe Checkout the address names the checkout session and its workspace. Read them once, before the
// desk rewrites the address, and confirm the upgrade when that workspace's Billing page opens.
const returning = new URLSearchParams(location.search);
let pendingCheckout = /^cs_[A-Za-z0-9_]{8,250}$/.test(returning.get('checkout') ?? '')
  ? { session: returning.get('checkout'), workspace: returning.get('workspace') } : null;
// Stripe's customer portal, on a self-hosted server, comes back with `portal`.
let pendingPortal = returning.get('portal') === '1' ? returning.get('workspace') : null;
if (returning.has('checkout') || returning.has('portal')) {
  returning.delete('checkout');
  returning.delete('portal');
  history.replaceState(history.state, '', location.pathname + (returning.size ? '?' + returning : '') + location.hash);
}

export function initWorkspaceBilling({ api, workspace, notice }) {
  const dialog = document.querySelector('#workspace-billing-dialog');
  const get = name => dialog.querySelector(`[data-billing-${name}]`);
  const error = get('error');
  const status = get('status');
  const profileForm = get('profile-form');
  const invoiceForm = get('invoice-form');
  const alertForm = get('alert-form');
  const selectedInvoice = get('invoice');
  const planBox = get('plan');
  let scope;
  let currentUsage = [];
  let refreshRevision = 0;
  let detailsRevision = 0;

  function current(target) {
    return scope === target && workspace() === target && dialog.open;
  }

  const base = target => `/api/workspaces/${target.id}/billing`;

  function showError(message = '') {
    error.hidden = !message;
    error.textContent = message;
  }

  function fillThreshold() {
    const rule = currentUsage.find(row => row.channel === alertForm.elements.channel.value);
    alertForm.elements.threshold.value = rule?.threshold ?? '';
  }

  function renderUsage({ month, usage, alerts }) {
    currentUsage = usage;
    const monthLabel = monthDate.format(new Date(month + '-01T00:00:00Z'));
    get('usage').innerHTML = `<p class="billing-usage-period">${escapeHTML(monthLabel)} (UTC)</p><dl class="billing-meters">${usage.map(({ label, count, threshold }) => {
      const state = !threshold ? 'none' : count >= threshold ? 'over' : count >= threshold * 0.8 ? 'warn' : 'ok';
      return `<div class="billing-meter" data-state="${state}"><dt>${escapeHTML(label)}</dt>
        <dd><strong>${count.toLocaleString()}</strong>${threshold ? `<span> / alert at ${threshold.toLocaleString()}</span>` : ''}</dd>
        ${threshold ? `<dd class="billing-meter-bar"><progress max="${threshold}" value="${Math.min(count, threshold)}" aria-label="${escapeHTML(label)} compared with its alert threshold"></progress></dd>`
          : '<dd class="billing-meter-note">No usage alert set</dd>'}</div>`;
    }).join('')}</dl>`;
    get('alerts').innerHTML = alerts.length ? `<h4>Usage alerts</h4><ul class="billing-alert-list">${alerts.map(alert =>
      `<li><span class="badge yellow">Alert</span><span>${escapeHTML(usage.find(row => row.channel === alert.channel).label)} reached ${alert.count.toLocaleString()} on ${escapeHTML(displayDate(alert.detectedAt))} (threshold ${alert.threshold.toLocaleString()}).</span></li>`).join('')}</ul>` : '';
  }

  function renderPlan(plan) {
    const pro = plan.plan === 'pro';
    const status = plan.pastDue ? '<span class="badge red">Payment past due</span>'
      : plan.endsAt || plan.stopsAt ? '<span class="badge yellow">Ending</span>' : pro ? '<span class="badge green">Active</span>' : '';
    const facts = [['Plan', (pro ? 'Pro' : 'Free') + ' ' + status],
      ['Price', pro && plan.complimentary ? 'No charge' : escapeHTML(pro ? monthly(plan.priceMinor) : monthly(0))]];
    if (plan.renewsAt) facts.push(['Renews on', escapeHTML(displayDate(plan.renewsAt))]);
    if (plan.endsAt) facts.push(['Pro ends on', escapeHTML(displayDate(plan.endsAt))]);
    const note = plan.pastDue ? 'Stripe couldn’t take the last payment and will try again. Update the card in Manage subscription to keep Pro.'
      : plan.endsAt ? 'The AI chatbot stops answering and PlentyChat branding comes back when Pro ends.'
      : plan.stopsAt ? `Another copy of this server is using this workspace’s Pro license, so Pro stops here on ${escapeHTML(displayDate(plan.stopsAt))}. If this is the server you use, move Pro here and turn the other one off.`
      : pro && plan.complimentary ? 'PlentyChat gave this workspace Pro at no charge.'
      : pro ? 'The AI chatbot answers customers with unlimited use, and you can hide “Powered by PlentyChat” in Messenger brands.'
      : plan.copied ? 'Another copy of this server is using this workspace’s Pro license. One license covers one server. If this is the server you use, move Pro here and turn the other one off.'
      : plan.elsewhere ? `This workspace’s Pro license is in use at ${escapeHTML(plan.elsewhere)}. Move it here if this server replaces that one, which then goes back to Free.`
      : plan.selfHosted ? `Upgrade this workspace for the AI chatbot, with the AI keys set on this server, and no PlentyChat branding, ${escapeHTML(monthly(plan.priceMinor))}. You’ll pay on Stripe’s secure page.`
      : plan.canUpgrade ? `Upgrade for the AI chatbot with unlimited use and no PlentyChat branding, ${escapeHTML(monthly(plan.priceMinor))}. You’ll pay on Stripe’s secure page.`
      : 'Upgrades aren’t available on this server yet.';
    const manage = plan.canManage && (pro || plan.elsewhere)
      ? '<button class="button billing-plan-action" type="button" data-plan-action="portal">Manage subscription</button>' : '';
    const action = !plan.canUpgrade ? '' : pro && !plan.stopsAt ? manage
      : `<button class="button primary billing-plan-action" type="button" data-plan-action="checkout">${plan.elsewhere || plan.copied ? 'Move Pro here' : 'Upgrade to Pro'}</button>${manage}`;
    planBox.innerHTML = `<div class="billing-plan"><span class="billing-plan-icon" aria-hidden="true"><span class="icon i-${pro ? 'chat' : 'report'}"></span></span>
      <div class="billing-plan-body"><dl class="settings-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
      <p class="billing-plan-note">${note}</p></div>${action}</div>`;
  }

  function render(data) {
    const { profile, invoices } = data;
    renderPlan(data.plan);
    const profileSummary = get('profile');
    const upcoming = profile?.expectedMinor == null ? '' : `<div><dt>Expected renewal</dt><dd>${escapeHTML(currency(profile.expectedMinor, profile.currency))}</dd></div>`;
    profileSummary.innerHTML = profile ? `<div class="billing-plan"><span class="billing-plan-icon" aria-hidden="true"><span class="icon i-report"></span></span>
      <dl class="settings-facts"><div><dt>Subscription</dt><dd>${escapeHTML(profile.subscription)}</dd></div>
      ${profile.renewalOn ? `<div><dt>Renewal date</dt><dd>${escapeHTML(displayDate(profile.renewalOn))}</dd></div>` : ''}${upcoming}</dl></div>`
      : '<p class="settings-inline-empty">No subscription recorded.</p>';
    profileForm.elements.subscription.value = profile?.subscription || '';
    profileForm.elements.renewalOn.value = profile?.renewalOn || '';
    profileForm.elements.expected.value = profile?.expectedMinor == null ? '' : (profile.expectedMinor / 100).toFixed(2);
    profileForm.elements.currency.value = profile?.currency || 'USD';
    invoiceForm.elements.currency.value = profile?.currency || 'USD';
    const invoicePath = scope ? base(scope) + '/invoices/' : '';
    get('history').innerHTML = invoices.length ? `<div class="desk-table-wrap"><table class="billing-invoice-table"><thead><tr><th scope="col">Invoice</th><th scope="col">Billing period</th>
      <th scope="col" class="settings-numeric">Total</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${invoices.map(row =>
      `<tr><th scope="row"><button class="settings-link-button" type="button" data-invoice-id="${row.id}">${escapeHTML(row.number)}</button></th>
        <td>${escapeHTML(displayDate(row.startsOn))} to ${escapeHTML(displayDate(row.endsOn))}</td>
        <td class="settings-numeric"><strong>${escapeHTML(currency(row.totalMinor, row.currency))}</strong></td>
        <td class="settings-row-actions">${invoicePath ? `<a class="button small ghost" href="${invoicePath}${row.id}/copy" download aria-label="Download invoice ${escapeHTML(row.number)}">Download</a>` : ''}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="settings-inline-empty">No invoices recorded.</p>';
    renderUsage(data);
    fillThreshold();
  }

  async function load(target, update = render) {
    const revision = ++refreshRevision;
    const data = await api(base(target));
    if (current(target) && revision === refreshRevision) update(data);
  }

  function bind(form, segment, method, body, feedback) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const target = scope;
      if (!target) return;
      showError();
      status.textContent = '';
      event.submitter.disabled = true;
      try {
        const result = await api(base(target) + '/' + segment, method, body(form.elements));
        if (!current(target)) return;
        if (segment === 'alerts') {
          renderUsage(result);
          fillThreshold();
        } else {
          if (segment === 'invoices') form.reset();
          await load(target);
        }
        if (current(target)) status.textContent = feedback;
      } catch (failure) {
        if (current(target)) showError(failure.message);
      } finally { event.submitter.disabled = false; }
    });
  }

  bind(profileForm, 'profile', 'PUT', form => ({
    subscription: form.subscription.value, renewalOn: form.renewalOn.value || null, currency: form.currency.value,
    expectedMinor: form.expected.value ? parseAmount(form.expected.value) : null,
  }), 'Subscription saved.');
  bind(invoiceForm, 'invoices', 'POST', form => ({
    number: form.number.value, issuedOn: form.issuedOn.value, startsOn: form.startsOn.value, endsOn: form.endsOn.value,
    totalMinor: parseAmount(form.total.value), currency: form.currency.value,
  }), 'Invoice recorded.');
  bind(alertForm, 'alerts', 'PUT', form => ({
    channel: form.channel.value, threshold: form.threshold.value ? Number(form.threshold.value) : null,
  }), 'Usage alert saved.');
  alertForm.elements.channel.addEventListener('change', fillThreshold);

  get('history').addEventListener('click', async event => {
    const trigger = event.target.closest('[data-invoice-id]');
    const target = scope;
    if (!target || !trigger) return;
    const revision = ++detailsRevision;
    const url = base(target) + '/invoices/' + trigger.dataset.invoiceId;
    showError();
    try {
      const invoice = await api(url);
      if (!current(target) || revision !== detailsRevision) return;
      selectedInvoice.innerHTML = `<header><h4>Invoice ${escapeHTML(invoice.number)}</h4><a class="button small" href="${url}/copy" download>Download invoice record</a></header><dl class="settings-facts">
        <div><dt>Issue date</dt><dd>${escapeHTML(displayDate(invoice.issuedOn))}</dd></div>
        <div><dt>Billing period</dt><dd>${escapeHTML(displayDate(invoice.startsOn))} to ${escapeHTML(displayDate(invoice.endsOn))}</dd></div>
        <div><dt>Total</dt><dd>${escapeHTML(currency(invoice.totalMinor, invoice.currency))}</dd></div>
        </dl>`;
      selectedInvoice.hidden = false;
      selectedInvoice.focus();
    } catch (failure) {
      if (current(target)) showError(failure.message);
    }
  });

  // Upgrade goes to Stripe Checkout; Manage subscription to Stripe's customer portal. Both come back to this page.
  planBox.addEventListener('click', async event => {
    const button = event.target.closest('[data-plan-action]');
    const target = scope;
    if (!button || !target) return;
    showError();
    button.disabled = true;
    status.textContent = button.dataset.planAction === 'checkout' ? 'Opening Stripe Checkout…' : 'Opening your subscription in Stripe…';
    try {
      const { url, plan } = await api(base(target) + '/plan/' + button.dataset.planAction, 'POST', {});
      if (!current(target)) return;
      if (url) location.assign(url);
      else {
        renderPlan(plan);
        status.textContent = 'This workspace’s Pro subscription is on this server now.';
      }
    } catch (failure) {
      if (current(target)) { status.textContent = ''; showError(failure.message); button.disabled = false; }
    }
  });

  async function confirmPortal(target) {
    if (pendingPortal !== String(target.id)) return;
    pendingPortal = null;
    const plan = await api(base(target) + '/plan/confirm', 'POST', {});
    if (current(target)) renderPlan(plan);
  }

  async function confirmCheckout(target) {
    const checkout = pendingCheckout;
    if (!checkout || checkout.workspace !== String(target.id)) return;
    pendingCheckout = null;
    status.textContent = 'Confirming your upgrade…';
    const plan = await api(base(target) + '/plan/confirm', 'POST', { sessionId: checkout.session });
    if (!current(target)) return;
    renderPlan(plan);
    status.textContent = plan.plan === 'pro' ? 'You’re on Pro. The AI chatbot can go live in AI Agent → Settings.'
      : 'Stripe is still confirming the payment. Reopen Billing in a minute to see Pro.';
  }

  dialog.addEventListener('close', () => { if (!dialog.open) scope = null; });

  return {
    async open() {
      const target = workspace();
      if (target?.role !== 'owner' || dialog.open) return;
      scope = target;
      currentUsage = [];
      selectedInvoice.hidden = true;
      selectedInvoice.replaceChildren();
      detailsRevision++;
      for (const form of [profileForm, invoiceForm, alertForm]) form.reset();
      for (const name of ['plan', 'profile', 'history', 'usage', 'alerts']) get(name).replaceChildren();
      showError();
      status.textContent = 'Loading billing and usage…';
      showSettingsEditor(dialog);
      try {
        await load(target);
        if (current(target)) status.textContent = '';
        if (current(target)) await confirmCheckout(target);
        if (current(target)) await confirmPortal(target);
      } catch (failure) { if (current(target)) { status.textContent = ''; showError(failure.message); } }
    },
    close() { if (dialog.open) dialog.close(); },
    receive({ channel, count, threshold }) {
      notice(`${channel === 'chat' ? 'Chat' : 'Email'} usage reached ${count.toLocaleString()} messages (threshold ${threshold.toLocaleString()}).`);
      if (scope && dialog.open && currentUsage.length) void load(scope, renderUsage).catch(() => {});
    },
  };
}
