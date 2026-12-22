// Whether customers can ask for a call from the Messenger's phone icon. It is off until an owner turns it on:
// Messenger calls connect only between browsers that can reach each other directly (no relay server), so a
// customer on another network usually can't be reached. Browser support line calls don't depend on it.
export function migrateMessengerCallSettings(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS messenger_call_settings (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      customer_requests INTEGER NOT NULL CHECK (customer_requests IN (0, 1)),
      updated_at INTEGER NOT NULL
    );
  `);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openMessengerCallSettings(db, transaction, audit) {
  const read = db.prepare('SELECT customer_requests AS requests FROM messenger_call_settings WHERE workspace_id = ?');
  const write = db.prepare(`INSERT INTO messenger_call_settings(workspace_id, customer_requests, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET customer_requests = excluded.customer_requests, updated_at = excluded.updated_at`);

  const customerRequests = async workspace => (await read.get(workspace))?.requests === 1;
  const settings = async workspace => ({ customerRequests: await customerRequests(workspace) });

  async function save(workspace, actor, input, now = Date.now()) {
    const value = input?.customerRequests;
    if (typeof value !== 'boolean') fail(400, 'Choose whether customers can request calls.');
    return transaction(async () => {
      // Saving the value it already has changes nothing, so it writes and logs nothing.
      if ((await customerRequests(workspace)) !== value) {
        await write.run(workspace, value ? 1 : 0, now);
        await audit(workspace, actor, value ? 'Turned on customer call requests' : 'Turned off customer call requests',
          'Messenger', 'Messenger calls');
      }
      return settings(workspace);
    });
  }

  // A browser support line's "ring a team" option asks for its call itself, whatever this setting says.
  const allowsRequest = (workspace, line) => line?.kind === 'team' || customerRequests(workspace);

  return { customerRequests, settings, save, allowsRequest };
}
