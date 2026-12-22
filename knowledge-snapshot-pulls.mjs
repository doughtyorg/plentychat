import { configureWebhookDelivery } from './webhook-delivery.mjs';

const keyPattern = /^[a-z0-9][a-z0-9-]{0,59}$/;
const formats = new Set(['wiki', 'zendesk']);

export function configureKnowledgeSnapshots(env, demo) {
  const delivery = configureWebhookDelivery(env.SUPPORT_KNOWLEDGE_SNAPSHOT_HOSTS, demo);
  const raw = JSON.parse(env.SUPPORT_KNOWLEDGE_SNAPSHOTS || '[]');
  if (!Array.isArray(raw) || raw.length > 40)
    throw new Error('SUPPORT_KNOWLEDGE_SNAPSHOTS must be a JSON array of up to 40 approved snapshots.');
  const sources = new Map();
  for (const entry of raw) {
    const { id, name, workspace, format, url } = entry ?? {};
    if (typeof id !== 'string' || !keyPattern.test(id) || typeof workspace !== 'string' || !keyPattern.test(workspace) ||
      typeof name !== 'string' || !name.trim() || name.length > 100 || !formats.has(format) || !delivery.accept(url))
      throw new Error('Configure approved Knowledge snapshots with an id, name, workspace slug, format and authorized URL.');
    const key = workspace + '/' + id;
    if (sources.has(key)) throw new Error('Knowledge snapshot IDs must be unique within a workspace.');
    sources.set(key, { id, name: name.trim(), workspace, format, url });
  }
  return {
    forWorkspace: slug => [...sources.values()].filter(source => source.workspace === slug)
      .map(({ id, name, format }) => ({ id, name, format })),
    async read(slug, id, format) {
      const source = typeof id === 'string' && sources.get(slug + '/' + id);
      if (!source || source.format !== format) throw Object.assign(new Error('This snapshot is unavailable for this workspace.'), { status: 404 });
      try { return await delivery.getJSON(source.url, 3_000_000); }
      catch { throw Object.assign(new Error('Could not read the approved snapshot. Check the source and try again.'), { status: 502 }); }
    },
  };
}
