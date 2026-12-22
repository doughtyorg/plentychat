// What one Bettercom process tells the others, so a browser connected to any web process hears about a change made
// in another (a teammate's reply, background work in the jobs process, a sign-out). On Postgres the messages go
// over LISTEN/NOTIFY (pgChannel in postgres-db.mjs); on SQLite there is one process and nothing to send.
//
// Messages are small JSON objects with a `kind` (see server.mjs): Postgres takes at most 8000 bytes, so a message
// over that goes without its payload, which only says what changed; browsers then reload what they show.
import { randomUUID } from 'node:crypto';

export const channelName = 'bettercom_events';
const largestMessage = 7_900;

/**
 * @param {{ notify(channel: string, text: string): Promise<any>, listen(channel: string, onMessage: (text: string) => void,
 *   onReconnect?: () => void): Promise<() => Promise<void>> } | null} channel
 * @param {(message: any) => any} handle what this process does with another's message
 */
export function openProcessEvents(channel, handle, { log = console, onReconnect = () => {} } = {}) {
  const from = randomUUID();
  return {
    // Sends without waiting: the message goes after any transaction in progress, and a failure is only logged.
    share(message) {
      if (!channel) return;
      let text = JSON.stringify({ ...message, from });
      if (Buffer.byteLength(text) > largestMessage) {
        log.warn(`A ${message.kind} message for the other processes was ${Buffer.byteLength(text)} bytes; it goes without its details.`);
        text = JSON.stringify({ ...message, payload: {}, from });
      }
      channel.notify(channelName, text).catch(error => log.error('Could not tell the other Bettercom processes: ' + error.message));
    },
    // Hears the other processes' messages until the returned function is called.
    listen() {
      if (!channel) return Promise.resolve(async () => {});
      return channel.listen(channelName, text => {
        let message;
        try {
          message = JSON.parse(text);
        } catch {
          return;
        }
        if (!message || message.from === from) return;
        Promise.resolve().then(() => handle(message))
          .catch(error => log.error('A message from another Bettercom process failed: ' + (error?.message ?? error)));
      }, onReconnect);
    },
  };
}
