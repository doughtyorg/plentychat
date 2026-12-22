import { tokenHash } from './accounts.mjs';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export async function openWorkspaceRemoval(db, transaction, accounts) {
  const reserve = db.prepare('INSERT INTO removed_workspaces(id, slug_hash) VALUES (?, ?)');
  const remove = db.prepare('DELETE FROM workspaces WHERE id = ?');
  // A Stripe subscription that will renew. Deleting the workspace would leave it charging with no Billing page to stop it.
  // For a license that another server holds, selfHostedPro.prepareRemoval has just asked Stripe.
  const renewing = db.prepare(`SELECT 1 FROM workspace_subscriptions WHERE workspace_id = ? AND stripe_subscription_id IS NOT NULL
    AND stripe_status IN ('active', 'trialing', 'past_due') AND ends_at IS NULL
    UNION ALL SELECT 1 FROM pro_licenses WHERE workspace_id = ? AND token IS NOT NULL AND ends_at IS NULL AND elsewhere IS NULL`);
  const sending = db.prepare(`SELECT EXISTS(SELECT 1 FROM email_items WHERE workspace_id = $workspace AND state = 'sending')
    OR EXISTS(SELECT 1 FROM outbound_deliveries WHERE workspace_id = $workspace AND state = 'sending')
    OR EXISTS(SELECT 1 FROM workspace_webhook_deliveries WHERE workspace_id = $workspace AND state = 'sending')
    OR EXISTS(SELECT 1 FROM sequence_webhook_jobs WHERE workspace_id = $workspace AND state = 'sending') AS active`);

  // Unscoped rows with non-cascading foreign keys take their scope from their parent rows.
  const removeDependents = [
    `DELETE FROM sequence_deliveries WHERE run_id IN (SELECT id FROM sequence_runs WHERE workspace_id = $workspace)
      OR message_id IN (SELECT m.id FROM messages m JOIN conversations c ON m.conversation_id = c.id WHERE c.workspace_id = $workspace)`,
    'DELETE FROM email_attachments WHERE message_id IN (SELECT message_id FROM email_items WHERE workspace_id = $workspace)',
    'DELETE FROM kb_searches WHERE center_id IN (SELECT id FROM kb_centers WHERE workspace_id = $workspace)',
    'DELETE FROM conversation_reads WHERE conversation_id IN (SELECT id FROM conversations WHERE workspace_id = $workspace)',
    `DELETE FROM mentions WHERE message_id IN (SELECT m.id FROM messages m
      JOIN conversations c ON m.conversation_id = c.id WHERE c.workspace_id = $workspace)`,
    'DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE workspace_id = $workspace)',
  ].map(sql => db.prepare(sql));
  // Every table with a workspace_id column, from the database's own catalog.
  const scopedTables = db.dialect === 'postgres'
    ? await db.prepare(`SELECT c.table_name AS name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = current_schema() AND c.column_name = 'workspace_id' ORDER BY c.table_name`).all()
    : await db.prepare(`SELECT s.name FROM sqlite_schema s WHERE s.type = 'table'
      AND EXISTS(SELECT 1 FROM pragma_table_info(s.name) WHERE name = 'workspace_id') ORDER BY s.name`).all();
  const removeScoped = scopedTables.map(({ name }) => db.prepare(`DELETE FROM "${name.replaceAll('"', '""')}" WHERE workspace_id = ?`));

  async function deleteWorkspace(id, actor, confirmation) {
    return transaction(async () => {
      const workspace = await accounts.workspaceFor(id, actor);
      if (!workspace) fail(404, 'Workspace not found.');
      if (workspace.role !== 'owner') fail(403, 'Only workspace owners can delete this workspace.');
      if (id === 1) fail(409, 'The primary workspace cannot be deleted from PlentyChat.');
      if (confirmation !== workspace.slug) fail(400, 'Enter the workspace slug exactly to confirm deletion.');
      if ((await renewing.get(id, id))) fail(409, 'Cancel Pro in Settings → Workspace → Billing and usage → Manage subscription before deleting this workspace.');
      if ((await sending.get({ workspace: id })).active) fail(409, 'Try again after the workspace’s current message deliveries finish.');
      await db.exec('PRAGMA defer_foreign_keys = ON');
      for (const statement of removeDependents) await statement.run({ workspace: id });
      for (const statement of removeScoped) await statement.run(id);
      await reserve.run(id, tokenHash(workspace.slug));
      await remove.run(id);
    });
  }

  return { deleteWorkspace };
}
