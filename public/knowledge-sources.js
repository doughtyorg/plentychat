import { showSettingsEditor } from './workspace-settings.js';
const $ = selector => document.querySelector(selector);
const count = (total, label) => total + ' ' + label + (total === 1 ? '' : 's');

const instructions = {
  once: 'Adds each page as an internal article your team can edit. Customers don’t see internal articles.',
  managed: 'Adds the pages as a read-only internal wiki. When the wiki changes, choose “Refresh a managed source” and upload the new file.',
  refresh: 'Upload a complete new copy of the file, using the same page IDs. Changed pages are updated, and pages missing from the new file are archived.',
  zendesk: 'Adds public Zendesk articles to the Help Center you choose as unpublished drafts, with their categories and sections as collections. Publish them when you’re ready.',
  'zendesk-managed': 'Keeps a read-only copy of your public Zendesk articles for your team. It stays out of your public Help Center.',
};

const examples = {
  wiki: `{
  "pages": [
    {
      "id": "returns-policy",
      "title": "Returns policy",
      "description": "How returns work",
      "markdown": "You can return items within **30 days**."
    },
    {
      "id": "shipping-times",
      "title": "Shipping times",
      "html": "<p>Orders ship in 1 to 2 business days.</p>"
    }
  ]
}`,
  zendesk: `{
  "categories": [{ "id": 1, "name": "Orders" }],
  "sections": [{ "id": 10, "category_id": 1, "name": "Shipping" }],
  "articles": [
    {
      "id": 100,
      "section_id": 10,
      "title": "Track your order",
      "body": "<p>Open Orders and choose your order.</p>",
      "locale": "en-us"
    }
  ]
}`,
};
const rules = {
  wiki: 'Each page needs a unique id (letters, numbers, dots, dashes or underscores), a title, and either markdown or html, not both. description and locale (default en) are optional. Up to 150 pages in a file under 2.9 MB.',
  zendesk: 'Combine the categories, sections and articles lists from Zendesk Guide’s Help Center API into one file. Each section must point to a category, and each article to a section. Draft articles and articles limited to a user segment are skipped. Up to 150 of each in a file under 2.9 MB.',
};

export function initKnowledgeSources({ api, getWorkspace, getCenters, reload }) {
  const dialog = $('#kb-sources-dialog');
  const form = $('#kb-sources-form');
  const submit = $('#kb-submit-source');
  const error = $('#kb-sources-error');
  const result = $('#kb-sources-result');
  const { mode, name, sourceId, centerId, file, snapshotKey } = form.elements;
  let sources = [];
  let approved = [];
  let generation = 0;
  let busy = false;

  const path = suffix => '/api/workspaces/' + getWorkspace().id + '/knowledge/sources' + suffix;
  function message(node, value = '') {
    node.textContent = value;
    node.hidden = !value;
  }

  function controls() {
    const type = mode.value;
    const refreshing = type === 'refresh';
    const target = refreshing && selectedSource();
    const available = refreshChoices();
    const pull = refreshing ? target?.snapshotKey : snapshotKey.value;
    $('#kb-source-name').hidden = name.disabled = !['once', 'managed', 'zendesk-managed'].includes(type);
    $('#kb-source-existing').hidden = sourceId.disabled = mode.value !== 'refresh';
    $('#kb-source-center').hidden = centerId.disabled = mode.value !== 'zendesk';
    $('#kb-source-snapshot').hidden = snapshotKey.disabled = refreshing || !available.length;
    $('#kb-source-file').hidden = file.disabled = Boolean(pull);
    $('#kb-source-format').textContent = pull && refreshing ?
      'Fetch the latest version from this source’s approved endpoint. Missing articles will be archived.' : instructions[type];
    const format = refreshing ? target?.format ?? 'wiki' : ['zendesk', 'zendesk-managed'].includes(type) ? 'zendesk' : 'wiki';
    $('#kb-source-example-details').hidden = Boolean(pull);
    $('#kb-source-example').textContent = examples[format] ?? examples.wiki;
    $('#kb-source-rules').textContent = rules[format] ?? rules.wiki;
    submit.textContent = { once: 'Import copy', managed: 'Create managed wiki', refresh: pull ? 'Pull latest snapshot' : 'Replace snapshot',
      zendesk: 'Import drafts', 'zendesk-managed': 'Create managed mirror' }[type];
    submit.disabled = busy || (!sourceId.disabled && !sourceId.value) || (!centerId.disabled && !centerId.value);
  }

  const selectedSource = () => sources.find(row => row.id === Number(sourceId.value));
  function refreshChoices() {
    const format = ['zendesk', 'zendesk-managed'].includes(mode.value) ? 'zendesk' : 'wiki';
    const available = approved.filter(row => row.format === format);
    const selection = snapshotKey.value;
    snapshotKey.replaceChildren(new Option('Upload a JSON file', ''), ...available.map(row => new Option(row.name, row.id)));
    if (available.some(row => row.id === selection)) snapshotKey.value = selection;
    return available;
  }

  function options() {
    const currentId = sourceId.value;
    sourceId.replaceChildren(...sources.map(row => new Option(row.name + ' · ' + count(row.articleCount, 'article'), row.id)));
    if (sources.some(row => String(row.id) === currentId)) sourceId.value = currentId;
    mode.querySelector('[value="refresh"]').disabled = sources.length === 0;
  }

  $('#kb-open-sources').addEventListener('click', async () => {
    const request = ++generation;
    form.reset();
    sources = [];
    approved = [];
    options();
    message(error);
    message(result);
    centerId.replaceChildren(...getCenters().map(row => new Option(row.name, row.id)));
    busy = true;
    controls();
    showSettingsEditor(dialog);
    try {
      const data = await api(path(''));
      if (request !== generation || !dialog.open) return;
      sources = data.sources;
      approved = data.approved;
      options();
    } catch (failure) {
      if (request === generation && dialog.open) message(error, failure.message);
    } finally {
      if (request === generation) { busy = false; controls(); }
    }
  });
  for (const field of [mode, sourceId, centerId, snapshotKey]) field.addEventListener('change', () => {
    message(error);
    message(result);
    controls();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const request = generation;
    const type = mode.value;
    const target = type === 'refresh' ? selectedSource() : null;
    const pull = type === 'refresh' ? target?.snapshotKey : snapshotKey.value;
    const source = file.files[0];
    if (!pull && !source) return;
    if (source?.size > 2_900_000) return message(error, 'Choose a JSON file smaller than 2.9 MB.');
    const sourceName = name.value;
    const helpCenter = Number(centerId.value);
    busy = true;
    controls();
    message(error);
    message(result);
    try {
      let exported;
      if (!pull) {
        try { exported = JSON.parse(await source.text()); }
        catch { throw new Error('Choose a file containing valid JSON.'); }
      }
      if (request !== generation || !dialog.open) return;
      const saved = await api(path(target ? '/' + target.id : ''), target ? 'PATCH' : 'POST',
        { mode: type, name: sourceName, centerId: helpCenter, revision: target?.revision, snapshotKey: pull || null, exported });
      if (request !== generation || !dialog.open) return;
      if (saved.source) {
        sources = [...sources.filter(row => row.id !== saved.source.id), saved.source].sort((a, b) => a.name.localeCompare(b.name));
        options();
        sourceId.value = saved.source.id;
      }
      if (type === 'zendesk') message(result, count(saved.added, 'draft') + ' added to ' + count(saved.collections, 'collection') +
        '. ' + count(saved.skipped, 'private or draft source article') + ' skipped.');
      else if (type === 'refresh') message(result, `${saved.added} added, ${saved.updated} updated, ${saved.archived} archived.`);
      else if (type === 'zendesk-managed') message(result, count(saved.added, 'article') + ' added to the mirror.');
      else message(result, count(saved.added, 'internal article') + ' added.');
      file.value = '';
      reload();
    } catch (failure) {
      if (request === generation && dialog.open) message(error, failure.message);
    } finally {
      if (request === generation) { busy = false; controls(); }
    }
  });
  return { close() { generation++; if (dialog.open) dialog.close(); } };
}
