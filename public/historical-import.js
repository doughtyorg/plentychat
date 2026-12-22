import { showSettingsEditor } from './workspace-settings.js';
export function initHistoricalImport({ api, getWorkspace, onDone }) {
  const dialog=document.querySelector('#historical-import-dialog');
  const form=document.querySelector('#historical-import-form');
  const outcome=document.querySelector('#historical-import-result');
  const submit=form.querySelector('[type="submit"]');
  let requestId=0;
  document.querySelector('#open-historical-import').addEventListener('click',()=>{
    if (getWorkspace()?.role!=='owner') return;
    form.reset();
    outcome.replaceChildren();
    submit.disabled=false;
    showSettingsEditor(dialog);
  });
  dialog.addEventListener('close',()=>requestId++);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const workspace=getWorkspace();
    const file=form.elements.file.files[0];
    if (workspace?.role!=='owner' || !file) return;
    if (file.size>2_000_000) { outcome.textContent='Choose a JSON file smaller than 2 MB.'; return; }
    const request=++requestId;
    submit.disabled=true;
    outcome.textContent='Importing cases…';
    try {
      let data;
      try { data=JSON.parse(await file.text()); } catch { throw new Error('The file is not valid JSON.'); }
      if (request!==requestId || getWorkspace()!==workspace) return;
      const {results}=await api('/api/workspaces/'+workspace.id+'/historical-import','POST',data);
      if (request!==requestId || getWorkspace()!==workspace) return;
      const list=document.createElement('ul');
      for (const row of results) {
        const item=document.createElement('li');
        item.textContent=`${row.caseId} · ${row.created?'Imported':'Existing case'} · ${row.added} added · ${row.skipped} already present`;
        list.append(item);
      }
      outcome.replaceChildren(list);
      onDone();
    } catch(error) { if(request===requestId) outcome.textContent=error.message; }
    finally { if(request===requestId) submit.disabled=false; }
  });
  return {close(){if(dialog.open)dialog.close();}};
}
