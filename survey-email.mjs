import { randomBytes } from 'node:crypto';
import { tokenHash, tokenPattern } from './accounts.mjs';
import { escapeHTML } from './public/article-content.js';
import { filterInOrder } from './in-order.mjs';

const lifetime = 7 * 86_400_000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./engagement.mjs').openEngagement>} engagement
 * @param {ReturnType<typeof import('./contacts.mjs').openContacts>} contacts
 * @param {ReturnType<typeof import('./outbound.mjs').openOutbound>} outbound
 * @param {import('./db.mjs').Database} db
 */
export function openSurveyEmail(db, engagement, contacts, outbound) {
  const create = db.prepare(`INSERT INTO survey_email_invitations(workspace_id,survey_id,version,contact_id,token_hash,created_at,expires_at)
    VALUES(?,?,?,?,?,?,?) RETURNING id`);
  const seal = db.prepare('UPDATE survey_email_invitations SET message=? WHERE workspace_id=? AND survey_id=? AND id=? AND message IS NULL');
  const discard = db.prepare('DELETE FROM survey_email_invitations WHERE workspace_id=? AND survey_id=? AND id=? AND message IS NULL');
  const purge = db.prepare('DELETE FROM survey_email_invitations WHERE expires_at<=?');
  const stored = db.prepare('SELECT message FROM survey_email_invitations WHERE workspace_id=? AND survey_id=? AND id=? AND expires_at>?');
  const invitation = db.prepare(`SELECT workspace_id AS workspace,survey_id AS survey,version,contact_id AS contact
    FROM survey_email_invitations WHERE token_hash=? AND expires_at>? AND message IS NOT NULL`);

  async function draft(workspace, owner, survey, input, origin, now = Date.now()) { return db.transaction(async () => {
    const address = input?.email;
    if (typeof address !== 'string' || address.length > 254 || !address.trim()) fail(400, 'Enter the email of a workspace contact.');
    const active = found => filterInOrder(found, contact => contacts.isActive(workspace.id, contact));
    const owners = await active(await contacts.matchingEmail(workspace.id, address.trim()));
    const matches = owners.length ? owners : await active(await contacts.withEmail(workspace.id, address.trim()));
    if (matches.length !== 1) fail(422, 'Choose an active workspace contact with a unique email address.');
    const [contact] = matches;
    const audience = await outbound.preview(workspace, owner, { channel: 'email', recipientIds: [contact] }, now);
    if (audience.eligible !== 1) fail(422, audience.excluded[0]?.reason || 'This contact is ineligible for email.');
    const { state, first } = await engagement.emailSurvey(workspace.id, survey, contact, undefined, now);
    if (state.question?.id !== first.id) fail(409, 'This contact has already started answering this survey version.');
    const key = randomBytes(32).toString('base64url');
    const choices = first.options.map((label, index) => ({ label, href: origin + '/survey-response/' + key + '/' + index }));
    await purge.run(now);
    const { id } = await create.get(workspace.id, survey, state.version, contact, tokenHash(key), now, now + lifetime);
    const email = (await audience.sample[0]).email;
    const subject = state.title.replace(/[\r\n]+/g, ' ');
    const body = [first.label, ...choices.map(choice => choice.label + ': ' + choice.href)].join('\n\n');
    const html = `<h1>${escapeHTML(subject)}</h1><p>${escapeHTML(first.label)}</p><ul>${choices.map(({ href, label }) =>
      `<li><a href="${escapeHTML(href)}">${escapeHTML(String(label))}</a></li>`).join('')}</ul>
      <p>Choose an answer, then continue the survey online.</p>`;
    return { id, job: { address: email, workspaceName: workspace.name, subject, body, html } };
  }); }

  async function read(token, now = Date.now()) {
    const row = tokenPattern.test(token) && (await invitation.get(tokenHash(token), now));
    if (!row || !(await contacts.isActive(row.workspace, row.contact))) fail(404, 'This survey invitation expired or is no longer available.');
    return { ...row, ...await engagement.emailSurvey(row.workspace, row.survey, row.contact, row.version, now) };
  }

  async function answer(token, form, now = Date.now()) {
    const current = await read(token, now);
    const { state, first, viewer, workspace } = current;
    if (state.complete || form.get('question') !== state.question.id) return current;
    let value;
    if (state.question.id === first.id) {
      const raw = form.get('choice');
      const index = /^\d{1,2}$/.test(raw || '') ? Number(raw) : -1;
      if (!Object.hasOwn(first.options, index)) fail(400, 'Choose an answer from the invitation email.');
      value = first.options[index];
    } else {
      const answer = form.get('answer');
      if (answer === null || answer === '') fail(400, 'Enter an answer before continuing.');
      value = ['number', 'rating'].includes(state.question.type) ? Number(answer) : answer;
    }
    await engagement.act(workspace, viewer, { id: state.id, version: state.version, shared: state.slug, action: 'answer',
      questionId: state.question.id, answer: value }, now);
    return read(token, now);
  }

  async function mail(workspace, survey, id, now = Date.now()) {
    const file = (await stored.get(workspace, survey, id, now))?.message;
    if (!file) fail(404, 'This demo email is no longer available.');
    return Buffer.from(file);
  }

  return { draft, read, answer, mail,
    complete: (workspace, survey, id, content) => seal.run(content, workspace, survey, id),
    cancel: (workspace, survey, id) => discard.run(workspace, survey, id),
  };
}

export function responsePage(token, invitation, selection, error = '') {
  const { state, first } = invitation;
  const root = '/survey-response/' + token;
  const next = state.question;
  const id = next?.id;
  const start = id === first.id;
  const selected = selection !== undefined && Object.hasOwn(first.options, selection);
  let prompt = '';
  if (state.complete) prompt = '<div class="survey-complete"><span class="public-status-icon is-success" aria-hidden="true"></span><p role="status">Thanks for sharing your feedback.</p></div>';
  else if (start && !selected) prompt = `<h2>${escapeHTML(first.label)}</h2><ul class="survey-answers">${first.options.map((label, index) =>
    `<li><a href="${root}/${index}">${escapeHTML(String(label))}</a></li>`).join('')}</ul>`;
  else {
    const choices = next.type === 'rating' ? [1, 2, 3, 4, 5] : next.type === 'choice' ? next.options : null;
    const control = start ? `<input type="hidden" name="choice" value="${selection}"><p class="survey-selection">Your email answer · <strong>${escapeHTML(String(first.options[selection]))}</strong></p>`
      : choices ? `<div class="survey-radio">${choices.map(value => `<label><input type="radio" name="answer" value="${escapeHTML(String(value))}" required> ${escapeHTML(String(value))}</label>`).join('')}</div>`
        : next.type === 'number' ? '<label>Answer <input type="number" name="answer" step="any" required></label>'
          : `<label>Answer <textarea name="answer" rows="${next.type === 'short_text' ? 2 : 4}" maxlength="${next.type === 'short_text' ? 200 : 1500}" required></textarea></label>`;
    prompt = `<form action="${root}" method="post">
      <h2>${escapeHTML(next.label)}</h2><input type="hidden" name="question" value="${escapeHTML(id)}">
      ${control}<button type="submit">${start ? 'Continue with this answer' : 'Continue'}</button>
    </form>`;
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHTML(state.title)}</title><link rel="stylesheet" href="/survey-response.css"></head>
    <body class="public-page"><main class="public-card survey-card${state.complete ? ' is-complete' : ''}"><h1>${escapeHTML(state.title)}</h1>${state.description ? `<p class="public-lead">${escapeHTML(state.description)}</p>` : ''}
    ${error ? `<p class="public-error" role="alert">${escapeHTML(error)}</p>` : ''}${prompt}</main></body></html>`;
}
