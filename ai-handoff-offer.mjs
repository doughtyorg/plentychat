// The Messenger shows "Talk to a human" only under an AI reply that offers a person, so a customer
// asks the AI first instead of skipping it. The reply's own words are the signal: the agent's prompt
// names that button when it offers a teammate, and a canned fallback asks about one too.
const OFFER = new RegExp('(?<!\\p{L})(?:' + [
  'teammates?', 'team members?', 'humans?', 'real person', 'a person',
  'someone (?:from|on) (?:our|the) (?:support )?team', 'support (?:team|agents?|staff|specialists?)',
  'live (?:agent|chat|support)',
  // The Messenger's Spanish and French wording, for replies in the customer's language.
  'una persona', 'un humano', 'une personne', 'un humain',
].join('|') + ')(?!\\p{L})', 'iu');

export function offersHumanHelp(text) {
  return typeof text === 'string' && OFFER.test(text);
}
