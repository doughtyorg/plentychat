const labels={sent:'Sent',opened:'Opened',clicked:'Clicked',replied:'Replied'};

export function initOutboundEngagement({api, escape, workspace, campaign}) {
  const button=document.querySelector('#outbound-email-results');
  const dialog=document.querySelector('#outbound-engagement-dialog');
  const tabs=dialog.querySelector('[data-engagement-metrics]');
  const contacts=dialog.querySelector('[data-engagement-contacts]');
  const error=dialog.querySelector('[data-engagement-error]');
  const more=dialog.querySelector('[data-engagement-more]');
  let serial=0;
  let selected='sent';
  let next=null;

  async function show(metric, offset=0) {
    const row=campaign();
    const scope=workspace();
    if (!row?.id || !scope || !dialog.open) return;
    const request=++serial;
    error.hidden=true;
    more.disabled=true;
    try {
      const data=await api(`/api/workspaces/${scope.id}/outbound/${row.id}/engagement?metric=${metric}&offset=${offset}`);
      if (request!==serial || !dialog.open || scope!==workspace()) return;
      selected=data.metric;
      tabs.innerHTML=Object.entries(labels).map(([key,title])=>`<button type="button" class="button" data-email-metric="${key}"
        aria-pressed="${key===selected}">${title} <strong>${data.totals[key]}</strong></button>`).join('');
      const rows=data.contacts.map(item=>`<li><strong>${escape(item.name)}</strong> <span>${escape(item.address)}</span></li>`).join('');
      if (offset) contacts.insertAdjacentHTML('beforeend',rows);
      else contacts.innerHTML=rows || '<li>No contacts in this cohort.</li>';
      next=data.next;
      more.hidden=next===null;
    } catch(problem) {
      if (request!==serial || !dialog.open) return;
      error.textContent=problem.message;
      error.hidden=false;
    } finally {
      if (request===serial) more.disabled=false;
    }
  }

  button.addEventListener('click',()=>{
    if (dialog.open) return;
    tabs.replaceChildren();
    contacts.replaceChildren();
    more.hidden=true;
    dialog.showModal();
    void show('sent');
  });
  tabs.addEventListener('click',event=>{
    const metric=event.target.closest('[data-email-metric]')?.dataset.emailMetric;
    if (Object.hasOwn(labels,metric)) void show(metric);
  });
  more.addEventListener('click',()=>{if(next!==null)void show(selected,next);});
  dialog.addEventListener('close',()=>{serial++;});

  return { render(row) { button.hidden=row.channel!=='email' || row.queuedAt===null; }, close() { if(dialog.open)dialog.close(); } };
}
