const payments = { pending: 'Payment pending', paid: 'Paid', refunded: 'Refunded' };
const fulfillments = { unfulfilled: 'Unfulfilled', fulfilled: 'Fulfilled', partially_fulfilled: 'Partially fulfilled' };
const money = (cents, currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100);
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const $ = selector => document.querySelector(selector);

export function renderInboxOrders(thread, escape) {
  const card = thread.localOrders;
  if (!card) return '';
  return `<section class="thread-details inbox-orders" aria-labelledby="inbox-orders-heading">
    <h3 id="inbox-orders-heading">Local orders</h3>
    ${card.orders.length ? '<ul>' + card.orders.map(order => `<li><div><strong>${escape(order.shop)}</strong>
      <small>${escape(payments[order.payment])} · ${escape(fulfillments[order.fulfillment])}</small></div>
      <button class="button" type="button" data-local-order="${order.id}">Order ${escape(order.number)}</button></li>`).join('') + '</ul>'
      : '<p class="contact-empty">No local orders for this contact.</p>'}
    ${card.canManage ? `<div class="routing-actions"><button class="button" type="button" data-record-local-order>Record local order</button>
      <button class="button" type="button" data-configure-local-orders>${card.replacementsEnabled ? 'Disable' : 'Enable'} replacement requests</button>
      <button class="button" type="button" data-local-order-audit>View order activity</button></div>` : ''}
  </section>`;
}

export function initInboxOrders({ api, escape, selection, update, openAudit, notify }) {
  const dialog = $('#local-order-dialog');
  const content = $('#local-order-content');
  const error = $('#local-order-error');
  const title = $('#local-order-title');
  let current;

  const options = values => Object.entries(values).map(([key, text]) =>
    `<option value="${escape(key)}">${escape(text)}</option>`).join('');
  function message(value = '') {
    error.textContent = value;
    error.hidden = !value;
  }

  function viewOrder(order) {
    current.order = order.id;
    title.textContent = 'Order ' + order.number;
    content.innerHTML = `<p>${escape(order.shop)} · ${escape(dateTime.format(new Date(order.createdAt)))}<br>
      ${escape(payments[order.payment])} · ${escape(fulfillments[order.fulfillment])}</p>
      <ul class="email-side-links">${order.items.map(item => `<li>${escape(item.name)} × ${item.quantity}
      <small>${escape(money(item.priceCents, order.currency))} each</small></li>`).join('')}</ul>
      <dl class="sequence-totals"><div><dt>Subtotal</dt><dd>${escape(money(order.subtotalCents, order.currency))}</dd></div>
      <div><dt>Shipping</dt><dd>${escape(money(order.shippingCents, order.currency))}</dd></div>
      <div><dt>Tax</dt><dd>${escape(money(order.taxCents, order.currency))}</dd></div>
      <div><dt>Total</dt><dd>${escape(money(order.totalCents, order.currency))}</dd></div></dl>
      ${order.replacements.length ? '<section><h3>Replacement requests</h3><ul>' +
        order.replacements.map(row => `<li><strong>${escape(row.number)}</strong> · ${escape(row.reasonLabel)} · ${escape(money(row.totalCents, row.currency))}
          <small>${escape(payments[row.payment])} · ${escape(fulfillments[row.fulfillment])}</small>
          <ul>${row.items.map(item => `<li>${escape(item.name)} × ${item.quantity}</li>`).join('')}</ul></li>`).join('') + '</ul></section>' : ''}
      ${order.canReplace ? '<button class="button primary" type="button" data-open-order-replacement>Create replacement request</button>' : ''}`;
  }

  function replacementForm(order, reasons) {
    title.textContent = 'Replace items on order ' + order.number;
    current.requestId = crypto.randomUUID();
    content.innerHTML = `<form class="desk-form" data-order-replacement>
      <p>The replacement order total is ${escape(money(0, order.currency))}.</p>
      <fieldset><legend>Quantities to replace</legend>${order.items.filter(item => item.remaining > 0).map(item =>
        `<label>${escape(item.name)} · up to ${item.remaining}
          <input type="number" name="item-${item.id}" min="0" max="${item.remaining}" step="1" value="0" required></label>`).join('')}</fieldset>
      <label>Replacement reason<select name="reason" required><option value="">Choose a reason</option>${options(reasons)}</select></label>
      <div class="routing-actions"><button class="button primary" type="submit">Record replacement</button>
      <button class="button" type="button" data-return-to-order>Back to order</button></div>
    </form>`;
  }

  function newLine() {
    return '<div class="local-order-row local-order-line" data-local-order-line><label>Item name<input name="itemName" maxlength="100" required></label>' +
      '<label>Quantity<input name="quantity" type="number" min="1" max="1000" value="1" required></label>' +
      '<label>Unit price<input name="price" type="number" min="0" step="0.01" value="0" required></label></div>';
  }
  function newOrder() {
    title.textContent = 'Record local order';
    content.innerHTML = `<form class="desk-form" data-new-local-order>
      <div class="local-order-row"><label>Order number<input name="number" maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{0,39}" required></label>
      <label>Store name<input name="shop" maxlength="80" required></label></div>
      <div class="local-order-row local-order-status"><label>Currency<select name="currency">${options({ USD: 'USD', EUR: 'EUR', GBP: 'GBP', CAD: 'CAD', AUD: 'AUD' })}</select></label>
      <label>Payment<select name="payment">${options(payments)}</select></label>
      <label>Fulfillment<select name="fulfillment">${options(fulfillments)}</select></label></div>
      <fieldset><legend>Order items</legend><div data-local-order-lines>${newLine()}</div>
      <button class="button" type="button" data-add-order-line>Add line item</button></fieldset>
      <div class="local-order-row"><label>Shipping<input name="shipping" type="number" min="0" step="0.01" value="0" required></label>
      <label>Tax<input name="tax" type="number" min="0" step="0.01" value="0" required></label></div>
      <button class="button primary" type="submit">Save local order</button></form>`;
  }

  const context = () => {
    const { workspace, thread } = selection();
    return workspace && thread ? { workspace, thread: thread.id, card: thread.localOrders } : null;
  };
  const stillSelected = selected => {
    const latest = context();
    return latest?.workspace === selected.workspace && latest.thread === selected.thread;
  };
  const route = selected => '/api/workspaces/' + selected.workspace + '/inbox/' + selected.thread + '/orders';

  $('#details-content').addEventListener('click', async event => {
    const button = event.target.closest('[data-local-order], [data-record-local-order], [data-configure-local-orders], [data-local-order-audit]');
    if (!button || button.disabled) return;
    const selected = context();
    if (!selected?.card) return;
    if (button.hasAttribute('data-local-order-audit')) return openAudit();
    if (button.hasAttribute('data-configure-local-orders')) {
      const enabled = !selected.card.replacementsEnabled;
      button.disabled = true;
      try {
        const { localOrders } = await api(route(selected) + '/settings', 'PATCH', { enabled });
        if (stillSelected(selected)) update(localOrders);
      } catch (failure) { if (stillSelected(selected)) notify(failure.message); }
      finally { button.disabled = false; }
      return;
    }
    current = selected;
    message();
    if (button.hasAttribute('data-record-local-order')) newOrder();
    else {
      const order = selected.card.orders.find(row => row.id === Number(button.dataset.localOrder));
      if (!order) return;
      viewOrder(order);
    }
    dialog.showModal();
  });

  content.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!current || !button) return;
    const order = current.card.orders.find(row => row.id === current.order);
    if (button.hasAttribute('data-open-order-replacement') && order?.canReplace) replacementForm(order, current.card.replacementReasons);
    if (button.hasAttribute('data-return-to-order') && order) { message(); viewOrder(order); }
    if (button.hasAttribute('data-add-order-line')) {
      const lines = content.querySelector('[data-local-order-lines]');
      if (lines.children.length < 20) lines.insertAdjacentHTML('beforeend', newLine());
      button.disabled = lines.children.length >= 20;
      lines.lastElementChild.querySelector('input').focus();
    }
  });

  content.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.target;
    const selected = current;
    const submit = form.querySelector('[type=submit]');
    if (!selected || !stillSelected(selected) || submit.disabled) return;
    const pricing = control => Math.round(control.valueAsNumber * 100);
    const replacement = form.hasAttribute('data-order-replacement');
    let data;
    if (replacement) {
      const items = [...new FormData(form)].filter(([name, value]) => name.startsWith('item-') && Number(value) > 0)
        .map(([name, value]) => ({ id: Number(name.slice(5)), quantity: Number(value) }));
      if (!items.length) return message('Choose at least one item to replace.');
      data = { items, reason: form.elements.reason.value, requestId: selected.requestId };
    } else {
      const fields = form.elements;
      const items = [...form.querySelectorAll('[data-local-order-line]')].map(line => ({
        name: line.querySelector('[name=itemName]').value, quantity: line.querySelector('[name=quantity]').valueAsNumber,
        priceCents: pricing(line.querySelector('[name=price]')),
      }));
      data = { number: fields.number.value, shop: fields.shop.value, currency: fields.currency.value, payment: fields.payment.value,
        fulfillment: fields.fulfillment.value, shippingCents: pricing(fields.shipping), taxCents: pricing(fields.tax), items };
    }
    submit.disabled = true;
    message();
    try {
      const suffix = replacement ? '/' + selected.order + '/replacement' : '';
      const { localOrders, result } = await api(route(selected) + suffix, 'POST', data);
      if (!stillSelected(selected)) return;
      update(localOrders);
      if (current !== selected || !dialog.open) return;
      current.card = localOrders;
      const savedOrder = localOrders.orders.find(row => row.id === (replacement ? selected.order : result.id));
      if (savedOrder) viewOrder(savedOrder);
      else dialog.close();
      notify(replacement ? 'Replacement recorded.' : 'Local order saved.');
    } catch (failure) { if (current === selected && stillSelected(selected)) message(failure.message); }
    finally { submit.disabled = false; }
  });

  return {
    select(thread) {
      if (current && current.thread !== thread) { current = null; dialog.close(); }
    },
  };
}
