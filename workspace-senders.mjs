// Every live workspace gets its own address on the email forwarding domain, such as acme@bettercom-mail.com.
// Email goes out from its current address, and mail sent to any of its addresses, current or earlier, comes back to it.
// The names themselves live in workspace-names.mjs.

/**
 * @param {Awaited<ReturnType<typeof import('./store.mjs').openStore>>['workspaceNames']} names
 */
export function configureWorkspaceSenders(domain, forwarding, names) {
  const name = domain?.trim().toLowerCase();
  if (!name) return null;
  if (!forwarding || name !== forwarding.domain)
    throw new Error('SUPPORT_EMAIL_WORKSPACE_DOMAIN must match the domain of SUPPORT_EMAIL_FORWARDING_ADDRESS.');
  const suffix = '@' + name;
  const local = /^[a-z0-9][a-z0-9.-]{0,63}$/;

  return {
    domain: name,
    address: async workspace => {
      const current = await names.emailName(workspace);
      return current ? current + suffix : null;
    },
    earlierAddresses: async workspace => (await names.earlierEmailNames(workspace)).map(earlier => earlier + suffix),
    async workspaceFor(recipient) {
      if (typeof recipient !== 'string' || !recipient.endsWith(suffix)) return null;
      const part = recipient.slice(0, -suffix.length);
      return local.test(part) ? names.workspaceFor(part) : null;
    },
  };
}
