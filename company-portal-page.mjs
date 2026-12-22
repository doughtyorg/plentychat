import { publicHelpTheme } from './help-theme.mjs';
import { escapeHTML as esc } from './public/article-content.js';

const views = { all: 'All', tickets: 'Tickets', conversations: 'Conversations' };
const statuses = { open: 'Open', waiting: 'Waiting', resolved: 'Closed' };
const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const kinds = { tickets: 'Ticket', conversations: 'Conversation' };

function statusTone(state) {
  const value = String(state || '').toLowerCase();
  if (/resolv|clos|done|complet|solved/.test(value)) return 'resolved';
  if (/wait|pending|hold|snooz/.test(value)) return 'waiting';
  if (/open|progress|submit|new|active/.test(value)) return 'open';
  return 'neutral';
}

const statusPill = state => `<span class="portal-status status-${statusTone(state)}">${esc(statuses[state] || state)}</span>`;

function ticketFields(fields) {
  return fields.map(({ key, label, kind, options, required, condition }) => {
    const name = `field-${esc(key)}`;
    const mandatory = required && !condition ? ' required' : '';
    const dependency = fields.find(field => field.key === condition?.field);
    const hint = dependency ? ` <small>For ${esc(dependency.label)} = ${esc(condition.value)}</small>` : '';
    if (kind === 'checkbox') return `<label class="portal-checkbox"><input type="checkbox" name="${name}" value="yes">${esc(label)}${hint}</label>`;
    const field = kind === 'select'
      ? `<select name="${name}"${mandatory}><option value="">Choose an option</option>${options.map(option => `<option>${esc(option)}</option>`).join('')}</select>`
      : `<input type="${kind}" name="${name}"${kind === 'number' ? ' step="any"' : ' maxlength="4000"'}${mandatory}>`;
    return `<label>${esc(label)}${hint}${field}</label>`;
  }).join('');
}

export function companyPortalPage(workspace, center, { member, view = 'all', query = '', rows, detail, types, type, error, denied } = {}) {
  const help = `/help/${workspace.slug}/${center.slug}`;
  const portal = help + '/portal';
  let content;
  if (denied) {
    content = '<div class="portal-denied"><span class="portal-lock" aria-hidden="true"></span><h1>Customer portal</h1><p>Open the Help Center from your signed-in account to view requests. Portal access is managed by your support administrator.</p>' +
      `<a class="button" href="${help}">Back to Help Center</a></div>`;
  } else if (detail) {
    const { record, messages, canReply, kind } = detail;
    content = `<a class="portal-back" href="${portal}">Back to requests</a><div class="portal-detail-heading"><h1>${esc(record.title)}</h1>
      ${statusPill(record.state)}</div>
      <ol class="portal-transcript" aria-label="Messages">${messages.map(message => `<li class="${message.sender === 'agent' ? 'from-support' : 'from-customer'}">
        <strong>${message.sender === 'agent' ? 'Support' : message.companyMember ? 'Company member' : 'Customer'}</strong><p>${esc(message.body)}</p></li>`).join('')}</ol>
      ${canReply ? `<form class="portal-form portal-reply" method="post" action="${portal}/${kind}/${record.id}">
        <label>Reply<textarea name="message" rows="4" maxlength="4000" required></textarea></label><button class="button" type="submit">Send reply</button></form>` : ''}`;
  } else if (types) {
    content = `<a class="portal-back" href="${portal}">Back to requests</a><h1>New request</h1>${types.length ? `<form class="portal-form portal-type-form" method="get" action="${portal}/new">
      <label>Ticket type<select name="type">${types.map(option => `<option value="${option.id}"${option.id === type?.id ? ' selected' : ''}>${esc(option.name)}</option>`).join('')}</select></label>
      <button class="button" type="submit">Choose ticket type</button></form>` : '<p class="portal-empty">No ticket forms are available.</p>'}
      ${type ? `<form class="portal-form" method="post" action="${portal}/new">
        <input type="hidden" name="type" value="${type.id}"><label>Subject<input name="title" maxlength="160" required></label>
        <label>Message<textarea name="message" rows="5" maxlength="4000" required></textarea></label>
        ${ticketFields(type.fields)}${member.visibility === 'company' ? `<label>Visibility<select name="visibility"><option value="own">Only me</option>
          <option value="company">Authorized members of ${esc(member.company)}</option></select></label>` : ''}
        <button class="button" type="submit">Submit request</button></form>` : ''}`;
  } else {
    content = `<div class="portal-heading"><div><h1>Customer portal</h1><p>${esc(member.company)}</p></div>
      <a class="button primary" href="${portal}/new">New request</a></div>
      <nav class="portal-views" aria-label="Request views">${Object.entries(views).map(([key, name]) =>
        `<a href="${portal}?${new URLSearchParams({ view: key, ...(query && { q: query }) })}"${view === key ? ' aria-current="page"' : ''}>${name}</a>`).join('')}</nav>
      <form class="portal-form portal-search" method="get" action="${portal}" role="search"><input type="hidden" name="view" value="${view}">
        <label>Search requests<input type="search" name="q" maxlength="150" value="${esc(query)}"></label><button class="button" type="submit">Search</button></form>
      ${rows.length ? `<ul class="help-article-list portal-requests">${rows.map(row => `<li><a class="portal-request-row" href="${portal}/${row.kind}/${row.id}">
        <strong>${esc(row.title)}</strong><span class="portal-request-meta">${kinds[row.kind] ? kinds[row.kind] + ' · ' : ''}Updated ${date.format(new Date(row.updatedAt))}</span>${statusPill(row.state)}<i aria-hidden="true"></i></a></li>`).join('')}</ul>` :
        '<p class="portal-empty">No requests match this view.</p>'}`;
  }
  const theme = publicHelpTheme(center.theme);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex"><title>Customer portal · ${esc(center.name)}</title>
    <link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/help.css">${theme.stylesheet}</head>
    <body class="help-site portal-site ${theme.className} help-font-${esc(center.font)}"><header class="help-banner compact-banner portal-banner">
    <div class="help-wrap help-brand-row"><a class="help-brand" href="${help}"><span class="help-brand-name">${esc(center.name)}</span></a>
    <nav class="help-portal-links" aria-label="Support links"><a href="${help}">Help Center</a></nav></div></header>
    <main class="help-wrap help-main portal-main">${error ? `<p class="portal-error" role="alert">${esc(error)}</p>` : ''}${content}</main></body></html>`;
}
