import { addWorkingTime } from './office-hours.mjs';
import { createHash } from 'node:crypto';
import { readOutboundEmailDesign } from './outbound-email-design.mjs';

export function migrateOutboundRuntime(db) {
  db.exec(`
    ALTER TABLE outbound_messages ADD COLUMN runtime TEXT NOT NULL DEFAULT '{}' CHECK(json_type(runtime)='object');
    ALTER TABLE outbound_deliveries ADD COLUMN goal_cursor INTEGER;
    CREATE INDEX outbound_active_ongoing ON outbound_messages(workspace_id,id)
      WHERE queued_at IS NOT NULL AND deleted_at IS NULL AND json_extract(runtime,'$.mode')='ongoing';
  `);
}

export function migrateOutboundVersions(db) {
  db.exec(`ALTER TABLE outbound_messages ADD COLUMN version_group INTEGER;
    ALTER TABLE outbound_messages ADD COLUMN version_number INTEGER NOT NULL DEFAULT 1;
    CREATE UNIQUE INDEX outbound_version_number ON outbound_messages(workspace_id,version_group,version_number)
      WHERE version_group IS NOT NULL;`);
}

function fail(message) { throw Object.assign(new Error(message), { status:400 }); }
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const condition = /\{\{#if (role|attribute:[1-9]\d{0,14})\s*=\s*([^{}\r\n]{1,100})\}\}((?:(?!\{\{#if|\{\{else|\{\{\/if)[\s\S])*)(?:\{\{else\}\}((?:(?!\{\{#if|\{\{else|\{\{\/if)[\s\S])*))?\{\{\/if\}\}/g;
export const emailCategories = {newsletter:'Newsletters','product-updates':'Product updates'};

export function campaignEmailCategory(value = '') {
  if (value !== '' && (typeof value !== 'string' || !Object.hasOwn(emailCategories,value))) fail('Choose an email subscription category.');
  return value;
}

export function campaignEmailPolicy(value = {}) {
  const { emailPurpose = 'marketing', includeOptedOut = false, mode = 'one-off' } = value;
  const emailCategory = campaignEmailCategory(value.emailCategory);
  if (!['marketing', 'transactional'].includes(emailPurpose) || typeof includeOptedOut !== 'boolean')
    fail('Choose a valid email purpose and whether to include recent opted-out contacts.');
  if (emailPurpose !== 'transactional' && includeOptedOut)
    fail('Only transactional emails can include opted-out contacts.');
  if (emailPurpose === 'transactional' && emailCategory)
    fail('Remove the marketing subscription category for a transactional email.');
  if (emailPurpose === 'transactional' && mode !== 'one-off')
    fail('Choose a one-time or scheduled send for transactional email.');
  return { emailPurpose, includeOptedOut, emailCategory };
}

export function migrateOutboundEmailCategories(db) {
  db.exec(`CREATE TABLE campaign_email_opt_outs (
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    address_hash TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('newsletter','product-updates')),
    PRIMARY KEY(workspace_id,address_hash,category)
  );`);
}

export function campaignConditions(copy) {
  if (/\{\{(?:#if|else|\/if)/.test(copy.replace(condition,'')))
    fail('Complete each conditional section before saving. Conditional sections cannot be nested.');
  return [...copy.matchAll(condition)].map(match => match[1]);
}

export function campaignSettings(value = {}) {
  const { mode = 'one-off', startAt = null, stopAt = null, timing = '', opens = null, closes = null, goal = null,
    experiment = null, anniversary = null, teaser = false, banner = false, recurrence = null, emailDesign = null,
    trackEngagement = false, senderMode = 'workspace', replyTeamId = null } = value ?? {};
  const email = campaignEmailPolicy(value ?? {});
  if (!['workspace', 'owner'].includes(senderMode) || (replyTeamId !== null && (!Number.isSafeInteger(replyTeamId) || replyTeamId < 1)))
    fail('Choose a Messenger sender and reply team.');
  if (typeof trackEngagement!=='boolean') fail(400,'Choose whether to track email engagement.');
  if (typeof teaser !== 'boolean' || typeof banner !== 'boolean' || (teaser && banner)) fail('Choose one in-app message format.');
  if (!['one-off','ongoing','event'].includes(mode) || !['','recipient','workspace'].includes(timing)) fail('Choose a campaign and delivery schedule.');
  if (mode==='event' && (typeof recurrence?.event !== 'string' || !/^[\w][\w.-]{0,99}$/.test(recurrence.event) ||
      !Number.isSafeInteger(recurrence?.spacingHours) || recurrence.spacingHours<1 || recurrence.spacingHours>720 ||
      timing || goal || experiment || anniversary || teaser || banner))
    fail('Event campaigns need an event and 1 to 720 hours between sends. Use plain Messenger message format with delivery at any time.');
  const stamp = value => value === null || (Number.isSafeInteger(value) && value > 0 && value < 8_000_000_000_000_000);
  if (!stamp(startAt) || !stamp(stopAt) || (startAt !== null && stopAt !== null && startAt >= stopAt))
    fail('Choose a start time before the stop time.');
  if (timing === 'recipient' && (typeof opens !== 'string' || typeof closes !== 'string' || !clock.test(opens) || !clock.test(closes) || opens >= closes))
    fail('Set a recipient delivery window with an opening before closing.');
  if (goal && (typeof goal.event !== 'string' || !/^[\w][\w.-]{0,99}$/.test(goal.event) || !Number.isSafeInteger(goal.days) || goal.days < 1 || goal.days > 365))
    fail('Enter a conversion event and a window from 1 to 365 days.');
  let test = null;
  if (experiment) {
    const { percent = 0, holdout = 0, subject = '', body = '', winner = null } = experiment;
    if (![percent,holdout].every(value => Number.isSafeInteger(value) && value >= 0) || percent + holdout < 1 || percent + holdout >= 100)
      fail('Allocate between 1 and 99 percent to the variant and holdout combined.');
    if (typeof subject !== 'string' || subject.length>160 || /[\r\n]/.test(subject) || typeof body !== 'string' || body.length>4000)
      fail('Enter a one-line variant subject and a message of up to 4,000 characters.');
    if (winner !== null && !['control','variant'].includes(winner)) fail('Choose a valid experiment winner.');
    test = { percent, holdout, subject:subject.trim(), body:body.trim(), winner };
  }
  if (anniversary && (mode!=='ongoing' || !Number.isSafeInteger(anniversary.attributeId) || anniversary.attributeId<1 ||
    !Number.isSafeInteger(anniversary.daysBefore) || anniversary.daysBefore<0 || anniversary.daysBefore>365))
    fail('Date reminders need an ongoing campaign, a date attribute and 0 to 365 days before the date.');
  return { mode, startAt, stopAt, timing, opens: timing === 'recipient' ? opens : null,
    closes: timing === 'recipient' ? closes : null, goal: goal ? { event:goal.event,days:goal.days } : null, experiment:test,
    anniversary:anniversary ? {attributeId:anniversary.attributeId,daysBefore:anniversary.daysBefore} : null, teaser, banner,
    recurrence:mode==='event' ? {event:recurrence.event,spacingHours:recurrence.spacingHours} : null,
    emailCategory:email.emailCategory, emailDesign:readOutboundEmailDesign(emailDesign),trackEngagement,
    ...(email.emailPurpose === 'transactional' && { emailPurpose: email.emailPurpose, includeOptedOut: email.includeOptedOut }),
    ...(senderMode === 'owner' && { senderMode }), ...(replyTeamId !== null && { replyTeamId }) };
}

/**
 * @param {ReturnType<typeof import('./outbound-runtime.mjs').campaignSettings>} settings
 * @param {ReturnType<typeof import('./outbound-runtime.mjs').scheduledDelivery>} now
 */
export function matchesReminder(settings, contact, now) {
  if (!settings.anniversary) return true;
  const {attributeId,daysBefore}=settings.anniversary;
  const value=JSON.parse(contact.attributes || '{}')[attributeId];
  const date=typeof value==='string' ? Date.parse(value) : NaN;
  const day=86_400_000;
  return Number.isFinite(date) && Math.floor(date/day)-daysBefore===Math.floor(now/day);
}

/**
 * @param {ReturnType<typeof import('./outbound-runtime.mjs').campaignSettings>['experiment']} experiment
 */
export function campaignCohort(campaign, contact, experiment) {
  if (!experiment) return null;
  const bucket = createHash('sha256').update(`${campaign}:${contact}`).digest().readUInt32BE() % 100;
  if (bucket < experiment.holdout) return 'holdout';
  return experiment.winner ?? (bucket < experiment.holdout + experiment.percent ? 'variant' : 'control');
}

/**
 * @param {ReturnType<typeof import('./outbound-runtime.mjs').campaignSettings>} settings
 */
export function scheduledDelivery(settings, contact, schedule, now) {
  const earliest = Math.max(now, settings.startAt || 0);
  let due = earliest;
  if (settings.timing === 'recipient') {
    let timezone = contact.timezone || 'UTC';
    try { new Intl.DateTimeFormat('en',{timeZone:timezone}); } catch { timezone = 'UTC'; }
    due = addWorkingTime({ timezone, days: Array(7).fill([settings.opens, settings.closes]) }, earliest, 0);
  }
  if (settings.timing === 'workspace' && schedule) due = addWorkingTime(schedule, earliest, 0);
  return settings.stopAt && settings.stopAt <= due ? null : due;
}

export function campaignCopy(text, contact, workspaceName) {
  const name = contact.role === 'Visitor' ? '' : String(contact.name || '').trim();
  const values = { customer_name:name, first_name:name.split(/\s+/)[0], workspace_name:workspaceName };
  const attributes = JSON.parse(contact.attributes || '{}');
  const sections = text.replace(condition, (_match, key, expected, yes, no) => {
    const value = key === 'role' ? contact.role : attributes[key.slice('attribute:'.length)];
    return value != null && String(value).toLowerCase() === expected.trim().toLowerCase() ? yes : no || '';
  });
  return sections.replace(/\{\{\s*(customer_name|first_name|workspace_name)(?:\s*\|\s*([^{}\r\n]{0,160}?))?\s*\}\}/g,
    (_match,key,fallback) => values[key] || fallback || '');
}
