// The app's own deterministic SQL functions. The server registers each where it opens the feature that uses
// it; a read process (read-process.mjs) registers all of them, so any query the server sends it can run there.
import { companyKey } from './companies.mjs';
import { contactEmailDomain, contactNameParts, contactPhoneKey, latestContactTime } from './contacts.mjs';
import { containsText, matches } from './contact-search.mjs';
import { tagKey } from './contact-tags.mjs';
import { smsPhone } from './sms-preferences.mjs';

export const inboxLower = value => String(value ?? '').normalize('NFKC').toLowerCase();

export const sqlFunctions = {
  company_key: companyKey,
  contact_given_name: name => contactNameParts(name)[0],
  contact_family_name: name => contactNameParts(name).slice(1).join(' '),
  contact_domain: contactEmailDomain,
  contact_latest: latestContactTime,
  contact_matches: (actual, op, expected, now) => Number(matches(actual, op, expected, now)),
  contact_contains: (value, needle) => Number(containsText(value, needle)),
  contact_phone_key: contactPhoneKey,
  contact_tag_key: tagKey,
  sms_phone: smsPhone,
  inbox_lower: inboxLower,
};

export function registerSqlFunctions(db) {
  for (const [name, implementation] of Object.entries(sqlFunctions))
    db.function(name, { deterministic: true }, implementation);
}
