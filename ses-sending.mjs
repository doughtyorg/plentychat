import nodemailer from 'nodemailer';
import { awsEncode, signAwsRequest } from './aws-signature.mjs';
import { supportMailOptions } from './email.mjs';

// Amazon SES verifies workspaces' own domains and sends their email (sending-domains.mjs). The installation's usual
// sender (Cloudflare Email Sending or SMTP) can only send from domains the operator set up, so mail from a workspace's
// own address goes through the SES API instead. Off (null) until all three settings are set.
export function configureSesSending(env) {
  const region = env.SUPPORT_SES_SENDING_REGION?.trim();
  const accessKeyId = env.SUPPORT_SES_SENDING_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.SUPPORT_SES_SENDING_SECRET_ACCESS_KEY?.trim();
  const endpoint = env.SUPPORT_SES_SENDING_ENDPOINT?.trim();
  if (!region && !accessKeyId && !secretAccessKey) return null;
  let local = null;
  try { local = endpoint ? new URL(endpoint) : null; } catch { local = undefined; }
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region ?? '') || !/^[A-Z0-9]{16,128}$/.test(accessKeyId ?? '') ||
      !/^\S{16,128}$/.test(secretAccessKey ?? '') || local === undefined || (local && !['http:', 'https:'].includes(local.protocol)))
    throw new Error('Set a valid SUPPORT_SES_SENDING_REGION, SUPPORT_SES_SENDING_ACCESS_KEY_ID and SUPPORT_SES_SENDING_SECRET_ACCESS_KEY.');
  return { region, credentials: { accessKeyId, secretAccessKey }, endpoint: local?.origin ?? null };
}

// SES replaces each message's Message-ID with its own; replies quote that one, so it is kept as the provider ID.
export const sesMessageId = (id, region) => `<${id}@${region === 'us-east-1' ? 'email' : region}.amazonses.com>`;

// Errors worth trying again later; any other refusal is permanent.
const retryable = new Set(['TooManyRequestsException', 'LimitExceededException', 'InternalFailure', 'ServiceUnavailable', 'ThrottlingException']);

export function openSesSending(config, { origin, footer, fetch = globalThis.fetch }) {
  const { region, credentials } = config;
  const base = config.endpoint ?? `https://email.${region}.amazonaws.com`;
  const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows',
    disableFileAccess: true, disableUrlAccess: true });

  async function call(method, path, input, timeout = 20_000) {
    const url = base + path;
    const body = input === undefined ? '' : JSON.stringify(input);
    const headers = signAwsRequest({ method, url, body, region, service: 'ses', credentials,
      headers: body ? { 'content-type': 'application/json' } : {} });
    let response;
    try {
      response = await fetch(url, { method, headers, body: body || undefined, signal: AbortSignal.timeout(timeout) });
    } catch {
      throw Object.assign(new Error('Amazon SES is unavailable.'), { sesStatus: 0 });
    }
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
    if (!response.ok) {
      const type = (response.headers.get('x-amzn-errortype') || '').split(':')[0] || String(data.__type ?? '').split('#').pop();
      throw Object.assign(new Error('Amazon SES refused the request (' + (type || response.status) + ').'),
        { sesStatus: response.status, sesType: type });
    }
    return data;
  }

  const identityPath = domain => '/v2/email/identities/' + awsEncode(domain);
  const tokensOf = data => Array.isArray(data?.DkimAttributes?.Tokens)
    ? data.DkimAttributes.Tokens.filter(token => typeof token === 'string' && /^[a-z0-9]{16,64}$/.test(token)).slice(0, 3) : [];

  return {
    async createIdentity(domain, tags) {
      const data = await call('POST', '/v2/email/identities', { EmailIdentity: domain, Tags: tags });
      const tokens = tokensOf(data);
      if (tokens.length !== 3) throw Object.assign(new Error('Amazon SES returned no DKIM records.'), { sesStatus: 502 });
      return { tokens };
    },
    async getIdentity(domain) {
      const data = await call('GET', identityPath(domain));
      const tags = Object.fromEntries((Array.isArray(data.Tags) ? data.Tags : [])
        .filter(tag => typeof tag?.Key === 'string' && typeof tag.Value === 'string').map(tag => [tag.Key, tag.Value]));
      return { verified: data.VerifiedForSendingStatus === true, dkimStatus: String(data.DkimAttributes?.Status ?? ''),
        tokens: tokensOf(data), tags };
    },
    deleteIdentity: domain => call('DELETE', identityPath(domain)),
    // Sends one prepared support email (see supportMailOptions) from its own From address.
    async deliver(job) {
      const sender = String(job.from ?? '').toLowerCase();
      const { envelope, message } = await composer.sendMail(supportMailOptions({ ...job, from: sender },
        { from: sender, allowedFrom: [sender], origin, footer }));
      if (envelope.to.length !== 1) throw Object.assign(new Error('Send one recipient per email.'), { responseCode: 550 });
      let data;
      try {
        data = await call('POST', '/v2/email/outbound-emails', { FromEmailAddress: envelope.from,
          Destination: { ToAddresses: envelope.to }, Content: { Raw: { Data: message.toString('base64') } } }, 60_000);
      } catch (error) {
        const retry = !error.sesStatus || error.sesStatus >= 500 || retryable.has(error.sesType);
        throw Object.assign(new Error('Email was not sent' + (error.sesType ? ' (' + error.sesType + ')' : '') + '.'),
          { responseCode: retry ? 451 : 550, sesType: error.sesType });
      }
      const id = typeof data.MessageId === 'string' && /^[\w-]{1,200}$/.test(data.MessageId) ? data.MessageId : null;
      return { providerId: id && sesMessageId(id, region) };
    },
  };
}
