import { randomBytes } from 'node:crypto';
import { tokenHash, tokenPattern } from './accounts.mjs';
import { storefrontOrigin } from './messenger-brands.mjs';
import { mapInOrder } from './in-order.mjs';

const kinds = new Set(['tour', 'tooltip']);
const short = /^[A-Za-z0-9_-]{1,48}$/;
const shareToken = /^[A-Za-z0-9_-]{22}$/;
const reasons = new Set(['element-missing', 'element-hidden', 'selector-invalid']);
const placements = new Set(['top', 'right', 'bottom', 'left']);
const advances = { pointer: ['continue', 'target'], message: ['continue'], video: ['continue', 'ended'] };
const visitorLifetime = 30 * 60_000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function text(value, limit, label, optional = false) {
  if (optional && (value === undefined || value === '')) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > limit) fail(400, `Enter ${label} of up to ${limit} characters.`);
  return value.trim();
}

export function siteGuidePage(value) {
  if (typeof value !== 'string' || value.length > 350 || !/^\/(?![\/\\])/.test(value) || /[?#\\\u0000-\u0020]/.test(value))
    fail(400, 'Enter a page path such as /account.');
  if (new URL(value, 'https://guide.example.test').pathname !== value) fail(400, 'Enter a normalized page path such as /account.');
  return value;
}

function selector(value) {
  const target = text(value, 350, 'a CSS selector');
  if (/[\u0000-\u001f\u007f]/.test(target)) fail(400, 'Enter a valid CSS selector.');
  return target;
}

function safeLink(value) {
  if (value === '' || value === undefined) return '';
  const link = text(value, 1024, 'a link');
  const parsed = URL.parse(link);
  const local = parsed?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if ((parsed?.protocol === 'https:' || local) && !parsed.username && !parsed.password) return parsed.href;
  if (link.startsWith('/') && !/^\/[\/\\]/.test(link) && !/[\s\\]/.test(link)) return link;
  fail(400, 'Use an HTTPS link or a relative URL on this website.');
}

/**
 * @param {ReturnType<typeof import('./messenger-brands.mjs').storefrontOrigin>} origin
 */
function mediaPath(value, origin, extension, label) {
  const url = URL.parse(text(value, 1024, label), origin);
  if (!url || url.origin !== origin || url.username || url.password || url.hash || !extension.test(url.pathname))
    fail(400, 'Host the video file and WebVTT captions on this website.');
  return url.pathname + url.search;
}

/**
 * @param {ReturnType<typeof import('./messenger-brands.mjs').storefrontOrigin>} origin
 */
function normalizeStep(input, origin) {
  const page = siteGuidePage(input?.page);
  if (!short.test(input?.id || '') || !Object.hasOwn(advances, input.type)
      || !advances[input.type].includes(input.advance) || !placements.has(input.placement))
    fail(400, 'Choose a step type, placement and advance action.');
  let media;
  if (input.type === 'video') {
    const language = input.captionLanguage ?? 'en';
    if (typeof language !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/i.test(language))
      fail(400, 'Enter a caption language such as en or es.');
    media = {
      video: mediaPath(input.video, origin, /\.(mp4|webm|ogv)$/i, 'a video file URL'),
      captions: mediaPath(input.captions, origin, /\.vtt$/i, 'a WebVTT captions URL'),
      captionLanguage: language,
    };
  }
  const link = safeLink(input.link);
  return {
    id: input.id, page, type: input.type, placement: input.placement, advance: input.advance,
    selector: input.type === 'message' ? '' : selector(input.selector),
    title: text(input.title, 120, 'a step title'), body: text(input.body, 1500, 'step instructions', true),
    link, linkLabel: link ? text(input.linkLabel, 80, 'a link label', true) || 'Learn more' : '',
    ...media,
  };
}

/**
 * @param {ReturnType<typeof import('./contact-search.mjs').openContactSearch>} contactSearch
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openSiteGuides(db, transaction, contactSearch) {
  const rows = db.prepare('SELECT * FROM site_guides WHERE workspace_id=? ORDER BY updated_at DESC,id DESC');
  const one = db.prepare('SELECT * FROM site_guides WHERE workspace_id=? AND id=?');
  const insert = db.prepare('INSERT INTO site_guides(workspace_id,kind,slug,draft,updated_at) VALUES(?,?,?,?,?) RETURNING id');
  const update = db.prepare('UPDATE site_guides SET draft=?,revision=revision+1,updated_at=? WHERE workspace_id=? AND id=?');
  const publishConfig = db.prepare('INSERT INTO site_guide_versions(guide_id,version,config,published_at) VALUES(?,?,?,?)');
  const setStatus = db.prepare('UPDATE site_guides SET version=?,active=?,revision=revision+1,updated_at=? WHERE workspace_id=? AND id=?');
  const byVersion = db.prepare('SELECT config,published_at AS publishedAt FROM site_guide_versions WHERE guide_id=? AND version=?');
  const live = db.prepare(`SELECT g.id,g.kind,g.slug,g.version,v.config FROM site_guides g JOIN site_guide_versions v
    ON v.guide_id=g.id AND v.version=g.version WHERE g.workspace_id=? AND g.active=1
    AND json_extract(v.config,'$.origin')=? ORDER BY g.id DESC`);
  const progress = db.prepare(`SELECT source,state,step_index AS stepIndex FROM site_guide_progress
    WHERE guide_id=? AND version=? AND participant=?`);
  const track = db.prepare(`INSERT INTO site_guide_progress(guide_id,version,participant,source,state,step_index,updated_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(guide_id,version,participant) DO UPDATE SET state=excluded.state,step_index=excluded.step_index,updated_at=excluded.updated_at`);
  const event = db.prepare(`INSERT INTO site_guide_events(guide_id,version,participant,step_id,event,reason,updated_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(guide_id,version,participant,step_id,event) DO UPDATE SET reason=excluded.reason,updated_at=excluded.updated_at`);
  const eventExists = db.prepare(`SELECT 1 FROM site_guide_events WHERE guide_id=? AND version=? AND participant=? AND step_id=? AND event=?`);
  const counts = db.prepare(`SELECT step_id AS stepId,event,reason,COUNT(*) AS count,MAX(updated_at) AS latest
    FROM site_guide_events WHERE guide_id=? AND version=? GROUP BY step_id,event,reason`);
  const finished = db.prepare(`SELECT COUNT(*) AS count FROM site_guide_progress WHERE guide_id=? AND version=? AND state='completed'`);
  const addPreview = db.prepare(`INSERT INTO site_guide_previews(workspace_id,owner_id,token_hash,origin,page,mode,config,expires_at)
    VALUES(?,?,?,?,?,?,?,?) RETURNING id`);
  const previewFor = db.prepare(`SELECT * FROM site_guide_previews WHERE workspace_id=? AND token_hash=? AND origin=? AND expires_at>?`);
  const previewResult = db.prepare(`SELECT mode,selector,expires_at AS expiresAt FROM site_guide_previews WHERE workspace_id=? AND owner_id=? AND id=? AND expires_at>?`);
  const savePick = db.prepare('UPDATE site_guide_previews SET selector=? WHERE id=? AND selector IS NULL');
  const removeExpired = db.prepare('DELETE FROM site_guide_previews WHERE expires_at<=?');

  const decode = async ({ draft, active, updated_at, workspace_id, ...row }) => {
    const current = active && row.kind === 'tour' && (await byVersion.get(row.id, row.version));
    const live = current && JSON.parse(current.config);
    const shareUrl = live ? live.origin + live.startPath + '#bc-guide=' + row.slug : '';
    return { ...row, draft: JSON.parse(draft), active: Boolean(active), updatedAt: updated_at, shareUrl };
  };
  const list = async workspace => (await mapInOrder((await rows.all(workspace)), decode));
  const catalog = async workspace => (await contactSearch.catalog({ id: workspace }, undefined)).segments.map(({ id, name }) => ({ id, name }));

  async function detail(workspace, id) {
    const row = await one.get(workspace, id);
    if (!row) fail(404, 'This site guide is unavailable.');
    return decode(row);
  }

  async function normalize(workspace, kind, input) {
    const title = text(input?.title, 120, 'a guide title');
    const origin = storefrontOrigin(input.origin);
    const startPath = siteGuidePage(input.startPath);
    const { audience = 'everyone', delivery = 'automatic', sharing = 'audience' } = input;
    if (!['everyone', 'visitors', 'identified'].includes(audience) && !(await catalog(workspace)).some(segment => segment.id === audience))
      fail(400, 'Choose an audience available in this workspace.');
    if (!['link', 'automatic'].includes(delivery) || !['audience', 'anyone'].includes(sharing))
      fail(400, 'Choose how to distribute this guide.');
    if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > (kind === 'tooltip' ? 1 : 25))
      fail(400, kind === 'tooltip' ? 'Add one tooltip target.' : 'Add between 1 and 25 tour steps.');
    const steps = input.steps.map(step => normalizeStep(step, origin));
    if (new Set(steps.map(step => step.id)).size !== steps.length || steps[0].page !== startPath)
      fail(400, 'Use distinct steps and set the first step on the start path.');
    if (kind === 'tooltip' && (steps[0].type !== 'pointer' || steps[0].advance !== 'continue'))
      fail(400, 'Choose an interface element for the tooltip.');
    return { title, origin, startPath, audience, delivery, sharing, steps };
  }

  async function save(workspace, id, input, now = Date.now()) {
    if (!kinds.has(input?.kind)) fail(400, 'Choose a tour or tooltip.');
    const { kind } = input;
    const draft = await normalize(workspace, kind, input);
    return transaction(async () => {
      if (id === undefined) return detail(workspace,
        (await insert.get(workspace, kind, randomBytes(16).toString('base64url'), JSON.stringify(draft), now)).id);
      const old = await detail(workspace, id);
      if (old.kind !== kind) fail(400, 'The guide format cannot change.');
      if (old.revision !== input.revision) fail(409, 'This guide changed. Reopen the latest draft.');
      await update.run(JSON.stringify(draft), now, workspace, id);
      return detail(workspace, id);
    });
  }

  async function publish(workspace, id, input, now = Date.now()) {
    if (typeof input?.active !== 'boolean') fail(400, 'Choose whether to publish or pause.');
    return transaction(async () => {
      const current = await detail(workspace, id);
      if (current.revision !== input.revision) fail(409, 'This guide changed. Reopen the latest draft.');
      let version = current.version;
      if (input.active) {
        version = (version ?? 0) + 1;
        const config = await normalize(workspace, current.kind, current.draft);
        await publishConfig.run(id, version, JSON.stringify(config), now);
      }
      await setStatus.run(version, Number(input.active), now, workspace, id);
      return detail(workspace, id);
    });
  }

  const guestId = viewer => tokenPattern.test(viewer.visitorToken || '') ? 'visitor:' + tokenHash(viewer.visitorToken) : '';
  const participant = viewer => viewer.contactId ? 'contact:' + viewer.contactId : guestId(viewer);
  const liveOn = async (workspace, origin) => (await live.all(workspace, origin)).map(row => ({ ...row, config: JSON.parse(row.config) }));

  async function audienceAllows(workspace, audience, viewer, now) {
    if (audience === 'everyone') return true;
    if (audience === 'visitors') return !viewer.signedIn;
    if (audience === 'identified') return Boolean(viewer.signedIn);
    if (!viewer.contactId) return false;
    try { return await contactSearch.matchesSegmentContact(workspace, audience, viewer.contactId, now); }
    catch (error) { if (error.status !== 422) throw error; return false; }
  }

  async function sourceFor(workspace, row, viewer, input, now) {
    const { audience, delivery, sharing } = row.config;
    const allowed = await audienceAllows(workspace, audience, viewer, now);
    const signal = await progress.get(row.id, row.version, participant(viewer));
    if (signal) return (allowed || (signal.source === 'link' && sharing === 'anyone')) ? signal.source : '';
    if (shareToken.test(input.share || '') && row.slug === input.share && (allowed || sharing === 'anyone')) return 'link';
    return delivery === 'automatic' && allowed ? 'automatic' : '';
  }

  const actorScope = (row, who) => tokenHash(row.slug + ':' + who);
  function card(row, who, index = 0) {
    const { id, kind, version, config } = row;
    return { id, kind, version, title: config.title, total: config.steps.length, index, step: config.steps[index],
      nextPage: config.steps[index + 1]?.page ?? null, scope: actorScope(row, who) };
  }

  async function widget(workspace, origin, viewer, input, now = Date.now()) {
    const page = siteGuidePage(input.path);
    const who = participant(viewer);
    if (!who) return { tour: null, tooltips: [] };
    const current = [];
    const starts = [];
    const tooltips = [];
    for (const row of (await liveOn(workspace, origin))) {
      const state = await progress.get(row.id, row.version, who);
      if (!(await sourceFor(workspace, row, viewer, input, now))) continue;
      if (row.kind === 'tooltip') {
        if (page === row.config.startPath) tooltips.push(card(row, who));
        continue;
      }
      if (state) {
        if (state.state === 'active' && row.config.steps[state.stepIndex]?.page === page) current.push(card(row, who, state.stepIndex));
        continue;
      }
      if (page === row.config.startPath) starts.push({ ...card(row, who), shared: row.slug === input.share });
    }
    return { tour: starts.find(guide => guide.shared) || current[0] || starts[0] || null, tooltips };
  }

  async function act(workspace, origin, viewer, input, now = Date.now()) {
    const page = siteGuidePage(input.path);
    const who = participant(viewer);
    if (!who) fail(401, 'Open the website to use this guide.');
    if (!Number.isSafeInteger(input.id) || !Number.isSafeInteger(input.version) || !Number.isSafeInteger(input.index))
      fail(400, 'Choose a current guide step.');
    return transaction(async () => {
      const row = (await liveOn(workspace, origin)).find(guide => guide.id === input.id && guide.version === input.version);
      const source = row && (await sourceFor(workspace, row, viewer, input, now));
      if (!row || !source || input.scope !== actorScope(row, who)) fail(404, 'This site guide is unavailable.');
      const step = row.config.steps[input.index];
      if (!step || step.page !== page) fail(404, 'This step is unavailable on this page.');
      const state = await progress.get(row.id, row.version, who);
      const advance = input.action === 'advance';
      if (advance && state && (state.stepIndex > input.index || state.state === 'completed')) return {};
      if ((state?.stepIndex ?? 0) !== input.index || (state && state.state !== 'active')) fail(409, 'This guide has moved to another step.');
      const write = (name, reason = null) => event.run(row.id, row.version, who, step.id, name, reason, now);
      const keep = (status, index = input.index) => track.run(row.id, row.version, who, source, status, index, now);
      if (input.action === 'missing' && step.type !== 'message' && reasons.has(input.reason)) {
        await write('missing', input.reason);
        if (row.kind === 'tour') await keep('active');
      } else if (input.action === 'view') {
        await write('view');
        if (row.kind === 'tour') await keep('active');
      } else if (input.action === 'click' && step.link && (await eventExists.get(row.id, row.version, who, step.id, 'view'))) {
        await write('click');
      } else if (row.kind === 'tour' && input.action === 'dismiss') await keep('dismissed');
      else if (row.kind === 'tour' && advance && (await eventExists.get(row.id, row.version, who, step.id, 'view'))) {
        if (input.index + 1 >= row.config.steps.length) await keep('completed');
        else await keep('active', input.index + 1);
      } else fail(400, 'Choose an available guide action.');
      return {};
    });
  }

  async function createPreview(workspace, owner, input, now = Date.now()) {
    const origin = storefrontOrigin(input?.origin);
    const mode = input.mode;
    if (!['pick', 'preview'].includes(mode)) fail(400, 'Choose a picker or preview.');
    if (mode === 'preview' && !kinds.has(input.kind)) fail(400, 'Choose a tour or tooltip.');
    const guide = mode === 'preview' ? { kind: input.kind, ...await normalize(workspace, input.kind, input) } : null;
    const page = guide?.startPath ?? siteGuidePage(input.page);
    const key = randomBytes(32).toString('base64url');
    const expiresAt = now + visitorLifetime;
    return transaction(async () => {
      await removeExpired.run(now);
      const { id } = await addPreview.get(workspace, owner, tokenHash(key), origin, page, mode,
        guide && JSON.stringify(guide), expiresAt);
      return { id, expiresAt, url: origin + page + '#bc-guide-preview=' + key };
    });
  }

  async function widgetPreview(workspace, origin, input, now = Date.now()) { return transaction(async () => {
    const page = siteGuidePage(input.path);
    const row = tokenPattern.test(input.preview || '') && (await previewFor.get(workspace, tokenHash(input.preview), origin, now));
    if (!row) fail(404, 'This website preview expired or belongs to another site.');
    if (row.mode === 'pick') {
      if (row.page !== page || row.selector) fail(404, 'This picker is unavailable on this page.');
      if (input.action === 'select') await savePick.run(selector(input.selector), row.id);
      else if (input.action !== 'load') fail(400, 'Choose a picker action.');
      return { mode: 'pick' };
    }
    if (input.action !== 'load') fail(400, 'Preview changes only affect this browser.');
    const guide = JSON.parse(row.config);
    if (!guide.steps.some(step => step.page === page)) fail(404, 'This preview has no step on this page.');
    return { mode: 'preview', guide };
  }); }

  async function pollPreview(workspace, owner, id, now = Date.now()) {
    const result = await previewResult.get(workspace, owner, id, now);
    if (!result) fail(404, 'This website preview has expired.');
    return result;
  }

  async function report(workspace, id) {
    const guide = await detail(workspace, id);
    const record = guide.version && (await byVersion.get(id, guide.version));
    if (!record) fail(404, 'Publish the guide before opening its report.');
    const config = JSON.parse(record.config);
    const tallies = await counts.all(id, guide.version);
    const steps = config.steps.map((step, index) => {
      const stats = tallies.filter(row => row.stepId === step.id);
      return { ...step, index, views: stats.find(row => row.event === 'view')?.count ?? 0,
        clicks: stats.find(row => row.event === 'click')?.count ?? 0,
        issues: stats.filter(row => row.event === 'missing').map(({ reason, count, latest }) => ({ reason, count, latest })) };
    });
    const starts = steps[0].views;
    return { version: guide.version, publishedAt: record.publishedAt, starts, finished: (await finished.get(id, guide.version)).count,
      steps: steps.map(step => ({ ...step, percentage: starts ? Math.round(step.views * 100 / starts) : 0 })) };
  }

  async function shareLinks(workspace, query) {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (await mapInOrder((await list(workspace)).filter(guide => guide.shareUrl), async guide => {
      const { title, origin, startPath } = JSON.parse((await byVersion.get(guide.id, guide.version)).config);
      return { type: 'tour', title, description: origin + startPath, path: guide.shareUrl };
    })).filter(link => words.every(word => (link.title + ' ' + link.description).toLowerCase().includes(word))).slice(0, 60);
  }

  return { list, catalog, save, publish, widget, act, createPreview, widgetPreview, pollPreview, report, shareLinks };
}
