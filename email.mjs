import nodemailer from 'nodemailer';
import { emailPattern } from './outbound.mjs';
import { isSesHost, smtpProviderId } from './mail-identifiers.mjs';
import { escapeHTML } from './public/article-content.js';

export const demoEmailAddress = 'support@supportdesk.example';

function senderAddresses(input, from) {
  const addresses = (input ?? '').split(/[\s,]+/).filter(Boolean);
  if (addresses.length > 50 || addresses.some(address => address.length > 254 || !emailPattern.test(address)))
    throw new Error('Set SUPPORT_EMAIL_FROM_ALIASES to up to 50 approved sender addresses.');
  return [...new Set([from, ...addresses].map(address => address.toLowerCase()))];
}

// Addresses the service sent from before SUPPORT_EMAIL_FROM moved. Mail can still carry one (an Inbox reply keeps the
// sender it was queued with, a thread the Reply-To it started with): it goes out from the current address instead.
function earlierSenders(input, from) {
  const addresses = (input ?? '').split(/[\s,]+/).filter(Boolean);
  if (addresses.length > 10 || addresses.some(address => address.length > 254 || !emailPattern.test(address)))
    throw new Error('Set SUPPORT_EMAIL_FROM_EARLIER to up to 10 earlier sender addresses.');
  return [...new Set(addresses.map(address => address.toLowerCase()))].filter(address => address !== from.toLowerCase());
}

// Each workspace's own address on this domain may send too (see workspace-senders.mjs).
function workspaceDomain(env) {
  const domain = env.SUPPORT_EMAIL_WORKSPACE_DOMAIN?.trim().toLowerCase();
  if (domain && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(domain)) throw new Error('Set SUPPORT_EMAIL_WORKSPACE_DOMAIN to a domain name.');
  return domain || null;
}

export function supportMailOptions(job, { from, replyTo = from, allowedFrom = [from.toLowerCase()], earlierFrom = [], workspaceDomain, origin, footer } = {}) {
  const current = address => address && !earlierFrom.includes(address.toLowerCase()) ? address : null;
  const sender = current(job.from) || from;
  const approved = allowedFrom.includes(sender.toLowerCase()) ||
    (workspaceDomain && sender.toLowerCase().endsWith('@' + workspaceDomain) && emailPattern.test(sender));
  if (!approved) throw Object.assign(new Error('The support sender is no longer approved.'), { responseCode: 550 });
  const unsubscribe = job.token ? origin + '/unsubscribe/' + job.token : null;
  const messageFooter = unsubscribe || job.emailPurpose === 'transactional' ? footer : null;
  const design = job.emailDesign;
  const tracking=job.trackingToken && origin ? origin+'/email-engagement/'+job.trackingToken : null;
  const actionTarget=tracking ? tracking+'/click' : design?.actionUrl;
  const action = design?.actionLabel ? `${design.actionLabel}: ${actionTarget}` : '';
  const text = [job.body, action, messageFooter, unsubscribe && 'Unsubscribe: ' + unsubscribe].filter(Boolean).join('\n\n');
  const logo = job.signatureLogo && job.signatureLogoMime;
  const image = job.emailImage;
  const attachments = [];
  if (image) attachments.push({ filename:image.filename, content:Buffer.from(image.content), contentType:image.mime, cid:'bettercom-campaign-image' });
  if (logo) attachments.push({ filename:'support-logo', content:Buffer.from(job.signatureLogo), contentType:job.signatureLogoMime, cid:'bettercom-support-logo' });
  for (const file of job.files ?? []) attachments.push({ filename:file.name, content:Buffer.from(file.content), contentType:file.mime || 'application/octet-stream' });
  const bodyHtml = input => escapeHTML(input).replaceAll('\n','<br>');
  const html = job.html ?? (design || tracking ? `<div style="max-width:560px;margin:auto;padding:16px;font:16px/1.55 Arial,sans-serif;color:#171d30">` +
    (image ? `<img src="cid:bettercom-campaign-image" style="display:block;width:100%;max-width:560px;height:auto;border-radius:8px" alt="${escapeHTML(design.imageAlt)}">` : '') +
    `<p>${bodyHtml(job.body)}</p>` + (action ? `<p><a href="${escapeHTML(actionTarget)}" style="display:inline-block;border-radius:8px;background:#2438bd;color:#fff;padding:12px 18px;text-decoration:none">${escapeHTML(design.actionLabel)}</a></p>` : '') +
    (messageFooter ? `<p>${bodyHtml(messageFooter)}</p>` : '') + (unsubscribe ? `<p><a href="${escapeHTML(unsubscribe)}">Unsubscribe</a></p>` : '') +
    (tracking ? `<img src="${escapeHTML(tracking+'/open.png')}" width="1" height="1" alt="">` : '') + '</div>' :
    logo ? `<p>${bodyHtml(text)}</p><p><img src="cid:bettercom-support-logo" width="120" alt="${escapeHTML(job.brand || job.workspaceName)}"></p>` : null);
  return {
    from: { name: job.fromName || job.brand || job.workspaceName, address: sender }, to: { address: job.address }, replyTo: current(job.replyTo) || replyTo,
    messageId: job.wireId, subject: job.subject, inReplyTo: job.references?.at(-1), references: job.references, text,
    ...(html && {html}), ...(attachments.length && {attachments}),
    ...(unsubscribe && { list: { unsubscribe }, headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }),
  };
}

// Cloudflare Email Sending errors that are worth retrying later; anything else is a permanent failure.
const relayRetryCodes = new Set(['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED', 'E_INTERNAL_SERVER_ERROR', 'E_EMAIL_SENDING_NOT_READY']);

// Sends through an HTTP relay (the Cloudflare Worker's email binding) instead of SMTP. The app builds
// the full message, so its Message-ID and threading headers reach the recipient unchanged.
function relayDelivery(env, origin) {
  let relay;
  try { relay = new URL(env.SUPPORT_EMAIL_RELAY.trim()); } catch { relay = null; }
  const from = env.SUPPORT_EMAIL_FROM?.trim();
  const replyTo = env.SUPPORT_EMAIL_REPLY_TO?.trim();
  const footer = env.SUPPORT_EMAIL_FOOTER?.trim();
  if (!relay || !['http:', 'https:'].includes(relay.protocol) || !from || !emailPattern.test(from) ||
      (replyTo && !emailPattern.test(replyTo)) || !origin?.startsWith('https://'))
    throw new Error('The email relay requires an HTTPS SUPPORT_ORIGIN, a valid SUPPORT_EMAIL_RELAY URL and a valid SUPPORT_EMAIL_FROM.');
  const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows',
    disableFileAccess: true, disableUrlAccess: true });
  const allowedFrom = senderAddresses(env.SUPPORT_EMAIL_FROM_ALIASES, from);
  const earlierFrom = earlierSenders(env.SUPPORT_EMAIL_FROM_EARLIER, from);
  const workspaces = workspaceDomain(env);
  const failed = (message, responseCode) => Object.assign(new Error(message), { responseCode });

  return {
    emailMode: 'smtp', from, replyTo: replyTo || from, allowedFrom, earlierFrom, provider: 'relay',
    async deliver(job) {
      const { envelope, message } = await composer.sendMail(supportMailOptions(job,
        { from, replyTo, allowedFrom, earlierFrom, workspaceDomain: workspaces, origin, footer }));
      if (envelope.to.length !== 1) throw failed('Send one recipient per email.', 550);
      let response;
      try {
        response = await fetch(relay, {
          method: 'POST', body: message, signal: AbortSignal.timeout(60_000),
          headers: { 'Content-Type': 'message/rfc822', 'X-Bettercom-Mail-From': envelope.from, 'X-Bettercom-Mail-To': envelope.to[0] },
        });
      } catch {
        throw failed('The email relay is unavailable.', 451);
      }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const code = typeof result.code === 'string' ? result.code : '';
        const retry = (response.status >= 500 && !code) || relayRetryCodes.has(code);
        throw failed('Email was not sent' + (code ? ' (' + code + ')' : '') + '.', retry ? 451 : 550);
      }
      const id = typeof result.messageId === 'string' ? result.messageId.replace(/^<|>$/g, '') : '';
      return { providerId: /^[^\s<>]{1,200}$/.test(id) ? '<' + id + '>' : null };
    },
  };
}

export function configureEmail(env, demo, origin) {
  if (demo) {
    const config = { emailMode: 'demo', from: demoEmailAddress, replyTo: demoEmailAddress,
      allowedFrom: senderAddresses(env.SUPPORT_EMAIL_FROM_ALIASES, demoEmailAddress) };
    const local = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
    const options = job => supportMailOptions(job, { ...config, origin: origin || 'http://localhost' });
    return { ...config, deliver: job => local.sendMail(options(job)),
      deliverSurvey: job => local.sendMail({ ...options(job), html: job.html }),
    };
  }
  if (env.SUPPORT_EMAIL_RELAY?.trim()) return relayDelivery(env, origin);
  const region = env.SUPPORT_SES_REGION?.trim();
  if (region && !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region)) throw new Error('Use a valid AWS Region for SUPPORT_SES_REGION.');
  const host = env.SUPPORT_SMTP_HOST?.trim() || (region
    ? 'email-smtp.' + region + '.amazonaws.com' + (region.startsWith('cn-') ? '.cn' : '') : null);
  if (!host) return { emailMode: 'unavailable' };
  const ses = isSesHost(host);

  const from = env.SUPPORT_EMAIL_FROM?.trim();
  const replyTo = env.SUPPORT_EMAIL_REPLY_TO?.trim();
  const port = Number(env.SUPPORT_SMTP_PORT || 587);
  const { SUPPORT_SMTP_USER: user, SUPPORT_SMTP_PASSWORD: pass } = env;
  const footer = env.SUPPORT_EMAIL_FOOTER?.trim();
  if (!from || !emailPattern.test(from) || (replyTo && !emailPattern.test(replyTo)) ||
      !Number.isInteger(port) || port < 1 || port > 65535 || Boolean(user) !== Boolean(pass) ||
      (ses && !user) || !origin?.startsWith('https://')) {
    throw new Error('SMTP requires an HTTPS SUPPORT_ORIGIN, a valid SUPPORT_EMAIL_FROM and port, and both authentication fields if used.');
  }
  const transport = nodemailer.createTransport({
    host, port, secure: port === 465 || port === 2465, requireTLS: true,
    auth: user ? { user, pass } : undefined,
    pool: true, maxConnections: 4, maxRequeues: 0,
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  const allowedFrom = senderAddresses(env.SUPPORT_EMAIL_FROM_ALIASES, from);
  const earlierFrom = earlierSenders(env.SUPPORT_EMAIL_FROM_EARLIER, from);
  const workspaces = workspaceDomain(env);

  return {
    emailMode: 'smtp', from, replyTo: replyTo || from, allowedFrom, earlierFrom, provider: ses ? 'ses' : 'smtp',
    verify: () => transport.verify(),
    close: () => transport.close(),
    async deliver(job) {
      const receipt = await transport.sendMail(supportMailOptions(job,
        { from, replyTo, allowedFrom, earlierFrom, workspaceDomain: workspaces, origin, footer }));
      return { providerId: smtpProviderId(host, receipt.response) };
    },
  };
}

export function unsubscribePage(complete, category = '') {
  const title = complete ? 'You’re unsubscribed' : category ? 'Unsubscribe from ' + category.toLowerCase() : 'Unsubscribe from emails';
  const description = category
    ? complete ? 'You’ll no longer receive ' + category.toLowerCase() + ' from this workspace.' : 'Stop receiving ' + category.toLowerCase() + ' from this workspace.'
    : complete ? 'You’ll no longer receive outbound emails from this workspace.' : 'Stop receiving one-off emails and email follow-ups from this workspace.';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} · Support Desk</title><link rel="stylesheet" href="/unsubscribe.css"></head>
    <body class="public-page"><main class="public-card is-centered public-unsubscribe">
    <span class="public-status-icon ${complete ? 'is-success' : 'is-mail'}" aria-hidden="true"></span><p class="public-eyebrow">Email preferences</p>
    <h1>${title}</h1><p class="public-lead">${description}</p>${complete ? '' : '<form method="post"><button type="submit">Unsubscribe</button></form>'}
    </main></body></html>`;
}
