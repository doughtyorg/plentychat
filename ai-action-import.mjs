// Only accept credentials supplied separately by the server after decryption.
// Imports never modify active flags or existing built-in permissions.
const list = value => Array.isArray(value) ? value.slice(0, 20) : [];
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

/**
 * @param {ReturnType<typeof import('./ai-action-credentials.mjs').openActionCredentials>} credentials
 * @param {Awaited<ReturnType<typeof import('./store.mjs').openStore>>} store
 */
export async function importActionBundle(store, workspace, actorId, bundle, credentials = {}) {
  const warnings = [];
  const procedures = new Map();
  let actionsAdded = 0;
  for (const item of list(bundle.procedures)) {
    try {
      const { name, triggerDescription, triggerKeywords, stepsText, priority } = object(item);
      if ((await store.aiProcedures.list(workspace)).procedures.some(p => p.name === name)) throw new Error('A procedure with this name already exists.');
      const proc = await store.aiProcedures.create(workspace, actorId, {
        name, triggerDescription, triggerKeywords, stepsText, priority, enabled: false,
      });
      procedures.set(proc.name, proc.id);
      const suggested = list(item.builtinActions).filter(name => typeof name === 'string');
      if (suggested.length) warnings.push('After reviewing ' + proc.name + ', enable it and select it for ' + suggested.join(', ') + ' under Built-in PlentyChat Actions.');
    } catch (err) {
      warnings.push('Procedure skipped (' + (item?.name || 'unnamed') + ') — ' + err.message);
    }
  }

  // Create the sources of lookup bindings before their dependants.
  const items = list(bundle.actions).filter(item => item && typeof item === 'object');
  items.sort((a, b) => Number(!!a.resultBindings?.length) - Number(!!b.resultBindings?.length));
  for (const item of items) {
    try {
      const httpMethod = String(item.httpMethod || item.method || 'GET').toUpperCase();
      const urlTemplate = item.urlTemplate || item.url;
      const headers = { ...object(item.headers) };
      const queryParams = object(item.queryParams);
      const bodyTemplate = object(item.bodyTemplate);
      const authType = item.authType || 'none';
      const authHeaderName = item.authHeaderName || '';
      for (const name of Object.keys(headers)) {
        if (authType !== 'none' && ['authorization', String(authHeaderName || 'X-API-Key').toLowerCase()].includes(name.toLowerCase())) {
          delete headers[name];
        } else if (/authorization|cookie|token|secret|api[-_]?key/i.test(name)) {
          throw new Error('Remove credential headers and choose an authentication type.');
        }
      }
      const request = JSON.stringify([urlTemplate, headers, queryParams, bodyTemplate]);
      const identityMode = item.identityMode ?? (request.includes('{{user_hash}}') ? 'signed' :
        request.includes('{{user_id}}') ? 'verified' : 'none');
      const properties = { ...object(item.inputSchema?.properties) };
      if (identityMode !== 'none') {
        delete properties.user_id;
        delete properties.user_hash;
      }
      const procedureId = item.procedureName && procedures.get(item.procedureName);
      if (item.procedureName && !procedureId) throw new Error('Include the matching procedure in this bundle.');
      const keys = Object.hasOwn(credentials, item.name) ? object(credentials[item.name]) : {};
      await store.aiActions.createAction(workspace, actorId, {
        authSecret: keys.authSecret,
        signingSecret: keys.signingSecret,
        name: item.name,
        label: item.label || item.name,
        // Chatbase calls an action's instructions "When to use"; that is a custom action's description here.
        description: item.whenToUse || item.description || ('Imported action ' + (item.name || '')).trim(),
        enabled: false,
        httpMethod, urlTemplate, headers, queryParams, bodyTemplate,
        inputSchema: { type: 'object', properties, required: item.inputSchema?.required },
        authType, authHeaderName, identityMode,
        procedureId: procedureId || null,
        requireConfirmation: item.requireConfirmation ?? httpMethod !== 'GET',
        confirmationText: item.confirmationText,
        resultBindings: item.resultBindings,
        timeoutMs: item.timeoutMs,
        responsePath: typeof item.responsePath === 'string' ? item.responsePath : '',
      });
      actionsAdded++;
    } catch (err) {
      warnings.push('Action skipped (' + (item.name || 'unnamed') + ') — ' + err.message);
    }
  }
  return { actionsAdded, proceduresAdded: procedures.size, warnings };
}
