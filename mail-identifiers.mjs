import { randomUUID } from 'node:crypto';

/**
 * @param {ReturnType<typeof import('./email.mjs').configureEmail>['from']} from
 */
export function newMessageId(from) {
  return `<${randomUUID()}@${from?.split('@').at(-1) || 'supportdesk.example'}>`;
}

export function messageIds(value) {
  const input = Array.isArray(value) ? value.join(' ') : typeof value === 'string' ? value : '';
  const ids = input.match(/<[^<>\s@]{1,250}@[^<>\s@]{1,250}>/g);
  const valid = ids?.slice(-40) ?? (/^[^<>\s@]{1,250}@[^<>\s@]{1,250}$/.test(input) ? ['<' + input + '>'] : []);
  // Decoding a header can leave a control character or half an emoji, which Postgres can't store or read back.
  return valid.filter(id => id.isWellFormed() && !/[\x00-\x1f\x7f]/.test(id)).map(id => id.slice(0, id.lastIndexOf('@') + 1) + id.slice(id.lastIndexOf('@') + 1).toLowerCase());
}

export const isSesHost = host => /^email-smtp(?:-fips)?\.[a-z0-9-]+\.(?:amazonaws\.com(?:\.cn)?|api\.aws)$/i.test(host ?? '');

export function smtpProviderId(host, response) {
  if (!isSesHost(host)) return null;
  const id = /^250(?:[ -]2\.0\.0)?\s+Ok\s+([\w-]+)\s*$/i.exec(response ?? '')?.[1];
  return id ? `<${id}@email.amazonses.com>` : null;
}
