export const supportedMessengerLocales = Object.freeze(['en', 'es', 'fr']);
const english = { locales: ['en'], defaultLocale: 'en', welcome: {} };

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function messengerLocale(value) {
  if (typeof value !== 'string' || value.length > 40 || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i.test(value)) return null;
  const language = value.split('-')[0].toLowerCase();
  return supportedMessengerLocales.includes(language) ? language : null;
}

function browserLocales(header) {
  return (typeof header === 'string' ? header.slice(0, 500).split(',') : [])
    .map(value => {
      const [tag, quality] = value.trim().split(';q=');
      return { locale: messengerLocale(tag), weight: quality === undefined ? 1 : Number(quality) };
    })
    .filter(({ locale, weight }) => locale && weight > 0 && weight <= 1)
    .sort((first, second) => second.weight - first.weight)
    .map(({ locale }) => locale);
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openMessengerLanguage(db, transaction) {
  const read = db.prepare('SELECT config,revision FROM workspace_messenger_languages WHERE workspace_id=?');
  const saveSettings = db.prepare(`INSERT INTO workspace_messenger_languages(workspace_id,config) VALUES(?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET config=excluded.config,revision=revision+1 RETURNING revision`);
  const contactLocale = db.prepare('SELECT locale FROM contact_messenger_language WHERE workspace_id=? AND contact_id=?');
  const setLocale = db.prepare(`INSERT INTO contact_messenger_language(workspace_id,contact_id,locale) VALUES(?,?,?)
    ON CONFLICT(workspace_id,contact_id) DO UPDATE SET locale=excluded.locale`);
  const clearLocale = db.prepare('DELETE FROM contact_messenger_language WHERE workspace_id=? AND contact_id=?');

  async function settings(workspace) {
    const row = await read.get(workspace);
    return row ? { ...JSON.parse(row.config), revision: row.revision } : { ...english, revision: 0 };
  }

  async function save(workspace, input) {
    const { locales, defaultLocale, welcome } = input;
    if (!Array.isArray(locales) || !locales.length || new Set(locales).size !== locales.length
        || locales.some(locale => !supportedMessengerLocales.includes(locale)) || !locales.includes(defaultLocale))
      fail(400, 'Enable at least one language and choose an enabled default.');
    if (!welcome || typeof welcome !== 'object' || Array.isArray(welcome)
        || Object.entries(welcome).some(([locale, value]) => !supportedMessengerLocales.includes(locale)
          || typeof value !== 'string' || value.trim().length > 90)) fail(400, 'Enter welcome headings of up to 90 characters.');
    const config = { locales, defaultLocale, welcome: Object.fromEntries(Object.entries(welcome).map(([locale, heading]) => [locale, heading.trim()])) };
    return transaction(async () => {
      if ((await settings(workspace)).revision !== input.revision) fail(412, 'Messenger languages changed. Reopen settings before editing.');
      return { ...config, revision: (await saveSettings.get(workspace, JSON.stringify(config))).revision };
    });
  }

  async function override(workspace, value) {
    if (value === undefined || value === null) return value;
    const locale = messengerLocale(value);
    if (!(await settings(workspace)).locales.includes(locale)) fail(400, 'Choose a language enabled for this Messenger.');
    return locale;
  }

  async function setContact(workspace, id, locale) { return transaction(async () => {
    if (locale === null) await clearLocale.run(workspace, id);
    else if (locale !== undefined) await setLocale.run(workspace, id, locale);
  }); }

  async function widget(workspace, id, header) {
    const config = await settings(workspace);
    const override = id && (await contactLocale.get(workspace, id))?.locale;
    const locale = [override, ...browserLocales(header)].find(value => config.locales.includes(value)) || config.defaultLocale;
    return { locale, welcome: config.welcome[locale] || '', configured: config.revision > 0 };
  }

  return { settings, save, override, setContact, widget };
}
