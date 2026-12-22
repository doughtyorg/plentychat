import { showSettingsEditor } from './workspace-settings.js';
export function initWorkspaceWebhooks({ api, workspace, escape }) {
  const dialog=document.querySelector('#event-webhooks-dialog');
  const form=dialog.querySelector('form[data-webhook-form]');
  const result=dialog.querySelector('[data-webhook-list]');
  const activity=dialog.querySelector('[data-webhook-activity]');
  const error=dialog.querySelector('[data-webhook-error]');
  const details=dialog.querySelector('[data-webhook-secret]');
  const secret=details.querySelector('input');
  let scope;
  let subscriptions=[];
  let activityRequest=0;
  const path=(id,hook='')=>`/api/workspaces/${id}/event-webhooks${hook ? '/'+hook : ''}`;
  const current = key => key===scope && key?.id===workspace()?.id && dialog.open;

  function feedback(text='') {
    error.textContent=text;
    error.hidden=!text;
  }

  function render() {
    result.innerHTML=subscriptions.length ? subscriptions.map(hook=>`<li><span class="ch-list-icon" aria-hidden="true"><svg class="ch-icon"><use href="#ch-icon-plug"/></svg></span>
      <span class="ch-list-main"><strong class="ch-mono" title="${escape(hook.endpoint)}">${escape(hook.endpoint)}</strong><small>Contact created</small></span>
      <span class="badge badge-dot"${hook.active ? ' data-tone="green"' : ''}>${hook.active ? 'Active' : 'Disabled'}</span>
      <span class="ch-list-actions"><button type="button" class="button small" data-webhook-history="${hook.id}">Delivery history</button>
        <button type="button" class="button small" data-webhook-toggle="${hook.id}">${hook.active ? 'Disable' : 'Enable'}</button></span></li>`).join('')
      : '<li class="ch-list-empty">No subscriptions yet. Add your URL below to start.</li>';
  }

  const deliveryTones={ queued:'blue', sending:'yellow', sent:'green', failed:'red' };

  async function open() {
    const active=workspace();
    if (active?.role!=='owner' || dialog.open) return;
    const key=scope={id:active.id};
    subscriptions=[];
    result.replaceChildren();
    activity.replaceChildren();
    form.reset();
    form.hidden=details.hidden=true;
    secret.value='';
    feedback();
    showSettingsEditor(dialog);
    try {
      const data=await api(path(key.id));
      if (!current(key)) return;
      subscriptions=data.subscriptions;
      render();
      form.hidden=!data.configured;
      if (!data.configured) activity.textContent=active.environment==='developer'
        ? 'Developer workspaces can’t send webhooks. Set up webhooks in a live workspace instead.'
        : 'Webhooks are turned off on this server. Ask whoever runs PlentyChat to add your URL’s hostname to SUPPORT_WEBHOOK_HOSTS, then reopen this page.';
    } catch (problem) { if (current(key)) feedback(problem.message); }
  }

  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const key=scope;
    const button=form.querySelector('[type=submit]');
    if (!current(key) || button.disabled) return;
    button.disabled=true;
    feedback();
    try {
      const hook=await api(path(key.id),'POST',{topic:'contact.created',endpoint:form.elements.endpoint.value});
      if (!current(key)) return;
      secret.value=hook.secret;
      details.hidden=false;
      secret.focus();
      secret.select();
      delete hook.secret;
      subscriptions.push(hook);
      render();
      form.reset();
    } catch (problem) { if (current(key)) feedback(problem.message); }
    finally { button.disabled=false; }
  });

  result.addEventListener('click',async event=>{
    const key=scope;
    const button=event.target.closest('button');
    const id=Number(button?.dataset.webhookToggle || button?.dataset.webhookHistory);
    const hook=subscriptions.find(row=>row.id===id);
    if (!hook || !current(key)) return;
    button.disabled=true;
    feedback();
    try {
      if (button.hasAttribute('data-webhook-toggle')) {
        const updated=await api(path(key.id,id),'PATCH',{active:!hook.active});
        if (!current(key)) return;
        Object.assign(hook,updated);
        render();
        return;
      }
      const request=++activityRequest;
      activity.textContent='Loading delivery history…';
      const data=await api(path(key.id,id));
      if (!current(key) || request!==activityRequest) return;
      activity.innerHTML=`<section class="ch-card"><header class="ch-card-header"><span class="ch-card-icon" aria-hidden="true"><svg class="ch-icon"><use href="#ch-icon-refresh"/></svg></span>
        <div><h3>Recent deliveries</h3><p class="ch-mono">${escape(hook.endpoint)}</p></div></header>${data.deliveries.length ? `<div class="desk-table-wrap"><table class="desk-table">
        <thead><tr><th scope="col">Contact</th><th scope="col">Status</th><th scope="col">Attempts</th><th scope="col">Response</th></tr></thead><tbody>${data.deliveries.map(row=>
        `<tr><td>Contact #${row.contactId}</td><td><span class="badge badge-dot"${deliveryTones[row.state] ? ` data-tone="${deliveryTones[row.state]}"` : ''}>${escape(row.state[0].toUpperCase()+row.state.slice(1))}</span></td>
        <td>${row.attempts}</td><td>${row.status ? `HTTP ${row.status}` : '—'}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="ch-empty-text">Nothing sent yet. Add a contact in Contacts to send a test event.</p>'}</section>`;
    } catch (problem) { if (current(key)) feedback(problem.message); }
    finally { button.disabled=false; }
  });

  const copy=details.querySelector('[data-webhook-copy]');
  copy.addEventListener('click',async()=>{
    try {
      await navigator.clipboard.writeText(secret.value);
      feedback();
      copy.lastChild.textContent='Copied';
      setTimeout(()=>{ copy.lastChild.textContent='Copy'; },1500);
    } catch { secret.focus(); secret.select(); feedback('Copy the selected secret with your keyboard.'); }
  });

  dialog.addEventListener('close',()=>{ if (!dialog.open) { scope=null; secret.value=''; } });
  return {open,close(){ if (dialog.open) dialog.close(); }};
}
