// The longest reply, note or saved reply a teammate can write. Messenger and email carry all of it.
export const replyTextLimit = 20_000;

// What one message holds on the channels that have their own limit. Instagram counts UTF-8 bytes.
const channelLimits = { sms: 1600, facebook: 2000, instagram: 1000, slack: 4000, teams: 4000, discord: 4000, telegram: 4000, whatsapp: 4000 };

/** How much of a channel's limit this text uses: { used, max, unit }. */
export function replyLength(text, channel) {
  const max = Object.hasOwn(channelLimits, channel) ? channelLimits[channel] : replyTextLimit;
  return channel === 'instagram' ? { used: new TextEncoder().encode(text).length, max, unit: 'bytes' }
    : { used: text.length, max, unit: 'characters' };
}
