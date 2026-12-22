import { showSettingsEditor } from './workspace-settings.js';

export function initClaudeConnector({ api, escape, workspace, notice }) {
  const dialog = document.querySelector('#claude-connector-dialog');
  const error = dialog.querySelector('#claude-connector-error');
  const mcpUrlEl = dialog.querySelector('#claude-connector-mcp-url');
  const cliCmdEl = dialog.querySelector('#claude-connector-cli-command');
  const localNote = dialog.querySelector('#claude-connector-local-note');
  const grantsBox = dialog.querySelector('#claude-connector-grants');
  const tokensBox = dialog.querySelector('#claude-connector-tokens');
  const tokenForm = dialog.querySelector('#claude-connector-token-form');
  const newTokenBox = dialog.querySelector('#claude-connector-new-token-box');
  const newTokenInput = dialog.querySelector('#claude-connector-new-token');
  const newTokenCli = dialog.querySelector('#claude-connector-new-token-cli');
  let selection = null;
  let mcpUrl = '';

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function clearNewTokenDisplay() {
    newTokenBox.hidden = true;
    newTokenInput.value = '';
    newTokenCli.textContent = '';
  }

  function formatDate(ms) {
    if (!ms) return 'Never';
    return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function renderGrants(grants) {
    if (!grants.length) {
      grantsBox.innerHTML = '<p class="desk-field-hint">No Claude OAuth connections yet. Add the connector URL in Claude to authorize access.</p>';
      return;
    }
    grantsBox.innerHTML = `<div class="desk-table-wrap"><table>
      <thead><tr><th>Client</th><th>Workspace scope</th><th>Authorized</th><th>Last used</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
      <tbody>${grants.map(g => `<tr>
        <td><strong>${escape(g.clientName)}</strong> <small>(${escape(g.userName)})</small></td>
        <td>${g.allOwned ? 'All owned workspaces + create new' : 'This workspace only'}</td>
        <td>${escape(formatDate(g.createdAt))}</td>
        <td>${escape(formatDate(g.lastUsedAt))}</td>
        <td><button type="button" class="button small danger-button" data-revoke-grant="${g.id}">Revoke</button></td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  function renderTokens(tokens) {
    if (!tokens.length) {
      tokensBox.innerHTML = '<p class="desk-field-hint">No direct connector tokens created yet.</p>';
      return;
    }
    tokensBox.innerHTML = `<div class="desk-table-wrap"><table>
      <thead><tr><th>Name</th><th>Ending</th><th>Workspace scope</th><th>Last used</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
      <tbody>${tokens.map(t => `<tr>
        <td><strong>${escape(t.name)}</strong></td>
        <td><code>…${escape(t.lastFour)}</code></td>
        <td>${t.allOwned ? 'All owned workspaces + create new' : 'This workspace only'}</td>
        <td>${escape(formatDate(t.lastUsedAt))}</td>
        <td><button type="button" class="button small danger-button" data-revoke-token="${t.id}">Revoke</button></td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  async function load() {
    const key = selection;
    if (!key) return;
    showError();
    try {
      const data = await api(`/api/workspaces/${key.id}/claude-connector`);
      if (selection !== key || workspace() !== key || !dialog.open) return;
      mcpUrl = data.mcpUrl;
      mcpUrlEl.textContent = data.mcpUrl;
      cliCmdEl.textContent = data.claudeCodeCommand;
      localNote.hidden = !data.localOriginWarning;
      renderGrants(data.grants || []);
      renderTokens(data.tokens || []);
    } catch (problem) {
      if (selection !== key || workspace() !== key || !dialog.open) return;
      showError(problem.message);
    }
  }

  tokenForm.addEventListener('submit', async event => {
    event.preventDefault();
    const key = selection;
    if (!key) return;
    showError();
    const submit = tokenForm.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const created = await api(`/api/workspaces/${key.id}/claude-connector/tokens`, 'POST', {
        name: tokenForm.elements.name.value,
        allOwned: tokenForm.elements.allOwned.checked,
      });
      if (selection !== key || workspace() !== key || !dialog.open) return;
      tokenForm.reset();
      const targetUrl = mcpUrl || `${location.origin}/mcp`;
      newTokenInput.value = created.token;
      newTokenCli.textContent = `claude mcp add --transport http plentychat ${targetUrl} --header "Authorization: Bearer ${created.token}"`;
      newTokenBox.hidden = false;
      notice?.('Claude connector token created. Copy it now — it is shown only once.');
      await load();
    } catch (problem) {
      if (selection === key && dialog.open) showError(problem.message);
    } finally {
      submit.disabled = false;
    }
  });

  dialog.addEventListener('click', async event => {
    const revokeGrant = event.target.closest('[data-revoke-grant]');
    if (revokeGrant && selection) {
      const key = selection;
      revokeGrant.disabled = true;
      showError();
      try {
        await api(`/api/workspaces/${key.id}/claude-connector/grants/${revokeGrant.dataset.revokeGrant}`, 'DELETE');
        if (selection !== key || workspace() !== key || !dialog.open) return;
        notice?.('Claude connection revoked.');
        await load();
      } catch (problem) {
        if (selection === key && dialog.open) {
          showError(problem.message);
          revokeGrant.disabled = false;
        }
      }
      return;
    }
    const revokeToken = event.target.closest('[data-revoke-token]');
    if (revokeToken && selection) {
      const key = selection;
      revokeToken.disabled = true;
      showError();
      try {
        await api(`/api/workspaces/${key.id}/claude-connector/tokens/${revokeToken.dataset.revokeToken}`, 'DELETE');
        if (selection !== key || workspace() !== key || !dialog.open) return;
        notice?.('Connector token revoked.');
        await load();
      } catch (problem) {
        if (selection === key && dialog.open) {
          showError(problem.message);
          revokeToken.disabled = false;
        }
      }
    }
  });

  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      selection = null;
      clearNewTokenDisplay();
    }
  });

  return {
    open() {
      selection = workspace();
      if (!selection || dialog.open) return;
      clearNewTokenDisplay();
      showSettingsEditor(dialog);
      return load();
    },
    close() {
      if (dialog.open) dialog.close();
    },
  };
}
