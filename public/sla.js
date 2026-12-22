import { showSettingsEditor } from './workspace-settings.js';
import { slaTargetLabels } from './report-fields.js';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function slaPanel(attached, policies, escape) {
  if (!policies.length) return '';
  const titles = attached?.targets.map(target => {
    let status;
    if (target.state === 'running') status = `Due ${date.format(target.deadline)}`;
    if (target.state === 'paused') status = `Paused · ${Math.ceil(target.remaining / 60_000)} min left`;
    if (target.state === 'met') status = 'Met';
    if (target.state === 'breached') status = 'Breached';
    return `<li><span>${slaTargetLabels[target.kind]} · ${target.targetMinutes} min</span>
      <strong data-sla-status="${target.state}"${target.state === 'running' ? ` data-sla-deadline="${target.deadline}"` : ''}>${status}</strong></li>`;
  }).join('') ?? '';
  return `<section class="thread-details">
    <h3>Service level</h3>
    <div class="detail-row"><label class="detail-label" for="thread-sla">SLA policy</label><select id="thread-sla">
      <option value="">No policy</option>${policies.map(policy => `<option value="${policy.id}" ${attached?.policyId === policy.id ? 'selected' : ''}>${escape(policy.name)}</option>`).join('')}
    </select></div>
    ${titles ? `<ul class="sla-targets">${titles}</ul>` : ''}
  </section>`;
}

export function updateSlaDeadlines() {
  for (const node of document.querySelectorAll('[data-sla-deadline][data-sla-status="running"]')) {
    if (Number(node.dataset.slaDeadline) > Date.now()) continue;
    node.dataset.slaStatus = 'breached';
    node.textContent = 'Breached';
  }
}

export function initSlaSettings({ api, notice, refresh }) {
  const open = document.querySelector('#edit-sla-policies');
  const dialog = document.querySelector('#sla-policies-dialog');
  const form = document.querySelector('#sla-policies-form');
  const error = document.querySelector('#sla-policies-error');
  const submit = form.querySelector('[type="submit"]');
  const { selection, name, first, next, close, officeHours, pauseWaiting, pauseSnoozed } = form.elements;
  const table = document.querySelector('#sla-policies-table');
  const editorTitle = document.querySelector('#sla-editor-title');
  let workspace, policies = [];

  const minutes = value => {
    if (value == null) return '—';
    const hours = Math.floor(value / 60);
    const rest = value % 60;
    return hours ? `${hours}h${rest ? ` ${rest}m` : ''}` : `${rest}m`;
  };
  const escapeText = value => String(value).replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

  function drawTable() {
    const current = selection.value;
    table.innerHTML = policies.length ? `<div class="desk-table-wrap"><table><thead><tr><th scope="col">Policy</th>
      <th scope="col" class="settings-numeric">First reply</th><th scope="col" class="settings-numeric">Next reply</th><th scope="col" class="settings-numeric">Time to close</th>
      <th scope="col">Clock</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${policies.map(policy => `
      <tr${String(policy.id) === current ? ' aria-current="true"' : ''}><th scope="row">${escapeText(policy.name)}</th>
        <td class="settings-numeric">${minutes(policy.first)}</td><td class="settings-numeric">${minutes(policy.next)}</td><td class="settings-numeric">${minutes(policy.close)}</td>
        <td><span class="sla-clock-badges">${policy.officeHours ? '<span class="badge blue">Office hours</span>' : '<span class="badge">24/7</span>'}${policy.pauseWaiting ? '<span class="badge">Pauses when waiting</span>' : ''}${policy.pauseSnoozed ? '<span class="badge">Pauses when snoozed</span>' : ''}</span></td>
        <td class="settings-row-actions"><button class="button small" type="button" data-sla-edit="${policy.id}" aria-label="Edit ${escapeText(policy.name)}">Edit</button></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="settings-inline-empty">No SLA policies yet. Create one below to start tracking reply targets.</p>';
  }

  function message(copy = '') {
    error.textContent = copy;
    error.hidden = !copy;
  }

  function fill() {
    const policy = policies.find(item => item.id === Number(selection.value));
    name.value = policy?.name ?? '';
    first.value = policy?.first ?? 60;
    next.value = policy?.next ?? 120;
    close.value = policy?.close ?? '';
    officeHours.checked = Boolean(policy?.officeHours);
    pauseWaiting.checked = Boolean(policy?.pauseWaiting);
    pauseSnoozed.checked = Boolean(policy?.pauseSnoozed);
    editorTitle.textContent = policy ? `Edit ${policy.name}` : 'New SLA policy';
    message();
    drawTable();
  }

  function showPolicies(selected) {
    selection.replaceChildren(new Option('New SLA policy', ''), ...policies.map(item => new Option(item.name, item.id)));
    if (selected && policies.some(policy => String(policy.id) === String(selected))) selection.value = selected;
    drawTable();
  }

  open.addEventListener('click', () => {
    showPolicies();
    fill();
    showSettingsEditor(dialog);
  });
  selection.addEventListener('change', fill);
  dialog.addEventListener('click', event => {
    const edit = event.target.closest('[data-sla-edit]');
    const create = event.target.closest('[data-sla-new]');
    if (!edit && !create) return;
    selection.value = edit ? edit.dataset.slaEdit : '';
    fill();
    name.focus();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const active = workspace.id;
    const id = selection.value;
    const path = `/api/workspaces/${active}/sla-policies`;
    submit.disabled = selection.disabled = true;
    try {
      const saved = await api(id ? `${path}/${id}` : path, id ? 'PATCH' : 'POST', {
        name: name.value, first: Number(first.value), next: Number(next.value),
        close: close.value ? Number(close.value) : null,
        officeHours: officeHours.checked, pauseWaiting: pauseWaiting.checked, pauseSnoozed: pauseSnoozed.checked,
      });
      if (workspace?.id !== active) return;
      if (dialog.matches(':modal')) dialog.close();
      else if (dialog.open) {
        policies = [...policies.filter(policy => policy.id !== saved.id), saved];
        showPolicies(saved.id);
        fill();
      }
      notice('SLA policy saved.');
      refresh();
    } catch (err) {
      if (workspace?.id === active) message(err.message);
    } finally {
      submit.disabled = selection.disabled = false;
    }
  });

  return {
    render(active, available) {
      if (active?.id !== workspace?.id && dialog.open) dialog.close();
      workspace = active;
      policies = available;
      if (dialog.open && !dialog.matches(':modal')) showPolicies(selection.value);
      open.hidden = active?.role !== 'owner';
    },
  };
}
