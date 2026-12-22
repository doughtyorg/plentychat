import { addWorkingTime } from './office-hours.mjs';

const timing = new Set(['inside', 'outside']);

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

export function readTriggerRules(input) {
  if (input.segment != null && (typeof input.segment !== 'string' || !/^[\w-]{1,30}$/.test(input.segment)))
    fail('Choose a saved contact segment.');
  if (input.hours != null && !timing.has(input.hours)) fail('Choose when this workflow should run.');
  if (input.event === 'reusable' && (input.segment || input.hours)) fail('Set audience and hours in the workflow that links to this reusable flow.');
  if (input.inbox != null && typeof input.inbox !== 'boolean') fail('Choose whether teammates can start this workflow.');
  if (input.inbox && input.event !== 'reusable') fail('Only reusable workflows can be started in the Inbox.');
  return { ...(input.segment ? { segment: input.segment } : {}), ...(input.hours ? { hours: input.hours } : {}),
    ...(input.inbox ? { inbox: true } : {}) };
}

/**
 * @param {ReturnType<typeof import('./contact-search.mjs').openContactSearch>} contactSearch
 * @param {ReturnType<typeof import('./office-hours.mjs').openOfficeHours>} officeHours
 * @param {import('./db.mjs').Database} db
 */
export function openWorkflowTriggers(db, contactSearch, officeHours) {
  const findContact = db.prepare('SELECT contact_id AS id FROM conversations WHERE workspace_id=? AND id=?');
  const segments = async workspace => (await contactSearch.catalog({ id: workspace }, null)).segments.map(({ id, name }) => ({ id, name }));

  async function withinHours(workspace, hours, at) {
    if (!hours) return true;
    const { own, defaults } = await officeHours.read(workspace, 0);
    return (addWorkingTime(own ?? defaults, at, 0) === at) === (hours === 'inside');
  }

  async function validate(workspace, trigger) {
    if (trigger.segment && !(await segments(workspace)).some(({ id }) => id === trigger.segment))
      fail('Choose an available saved contact segment.');
  }

  async function preview(workspace, trigger, input) {
    if (trigger.segment && typeof input.audienceMatch !== 'boolean') fail('Choose whether the sample contact matches the saved segment.');
    if (trigger.segment && !input.audienceMatch) return false;
    const at = input.at === undefined ? Date.now() : typeof input.at === 'string' && Date.parse(input.at);
    if (trigger.hours && !Number.isFinite(at)) fail('Enter a valid preview date and time.');
    return withinHours(workspace, trigger.hours, at);
  }

  async function eligibleContact(workspace, contact, trigger, createdAt) {
    const at = Date.parse(createdAt);
    if (!(await withinHours(workspace, trigger.hours, at))) return false;
    if (!trigger.segment) return true;
    try {
      return Boolean(contact && (await contactSearch.matchesSegmentContact(workspace, trigger.segment, contact, at)));
    } catch (error) {
      if (error.status === 422) return false; // The saved audience was removed after publication.
      throw error;
    }
  }

  return { segments, validate, eligibleContact, preview,
    eligible: async (workspace, conversation, trigger, now) =>
      eligibleContact(workspace, trigger.segment ? (await findContact.get(workspace, conversation))?.id : null, trigger, now) };
}
