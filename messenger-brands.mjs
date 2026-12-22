import { brandActionText } from './public/chat-brand.js';

const hex = /^#[\da-f]{6}$/i;
const basePalettes = {
  light: { action: '#263ac4', surface: '#ffffff', background: '#f8f7f4', text: '#202233' },
  dark: { action: '#8b9cff', surface: '#191b29', background: '#121420', text: '#f1f3ff' },
};

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function storefrontOrigin(value) {
  if (typeof value !== 'string' || value.length > 255 || !/^https?:\/\/[^/?#\\\s]+\/?$/i.test(value))
    fail(400, 'Enter a storefront origin such as https://shop.example.com.');
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    fail(400, 'Enter a storefront origin such as https://shop.example.com.');
  return url.origin;
}

function logoBytes(input) {
  if (!input || typeof input.encoded !== 'string' || input.encoded.length > 400_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.encoded))
    fail(400, 'Choose a PNG, JPEG, GIF, or WebP logo up to 300 KB.');
  const content = Buffer.from(input.encoded, 'base64');
  let type;
  if (content.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) type = 'image/png';
  else if (content[0] === 255 && content[1] === 216 && content[2] === 255) type = 'image/jpeg';
  else if (/^GIF8[79]a$/.test(content.toString('ascii', 0, 6))) type = 'image/gif';
  else if (content.toString('ascii', 0, 4) === 'RIFF' && content.toString('ascii', 8, 12) === 'WEBP') type = 'image/webp';
  if (!type || input.type !== type || content.length > 300_000) fail(400, 'Choose a PNG, JPEG, GIF, or WebP logo up to 300 KB.');
  return { type, content };
}

function brandConfig(input) {
  const theme = input.theme ?? 'system';
  const side = input.side ?? 'right';
  if (!['system', 'light', 'dark'].includes(theme) || !['left', 'right'].includes(side)) fail(400, 'Choose a theme and launcher side.');
  const measure = value => {
    if (!Number.isSafeInteger(value) || value < 0 || value > 120) fail(400, 'Choose a spacing value from 0 to 120 pixels.');
    return value;
  };
  const palettes = Object.fromEntries(Object.entries(basePalettes).map(([name, defaults]) =>
    [name, Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
      const value = input.palettes?.[name]?.[key] ?? fallback;
      if (typeof value !== 'string' || !hex.test(value)) fail(400, 'Use six-digit hexadecimal palette colors.');
      return [key, value.toLowerCase()];
    }))]));
  return { theme, side, horizontal: measure(input.horizontal ?? 16), vertical: measure(input.vertical ?? 16), palettes,
    helpCenter: input.helpCenter ?? '' };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openMessengerBrands(db, transaction) {
  const fields = 'id,name,origin,config,revision,logo IS NOT NULL AS hasLogo';
  const catalog = db.prepare(`SELECT ${fields} FROM messenger_brands WHERE workspace_id=? ORDER BY origin='',name COLLATE NOCASE,id`);
  const get = db.prepare(`SELECT ${fields} FROM messenger_brands WHERE workspace_id=? AND id=?`);
  const create = db.prepare(`INSERT INTO messenger_brands(workspace_id,name,origin,config,logo_type,logo)
    VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`);
  const update = db.prepare(`UPDATE OR IGNORE messenger_brands SET name=?,origin=?,config=?,revision=revision+1
    WHERE workspace_id=? AND id=? RETURNING id`);
  const updateLogo = db.prepare('UPDATE messenger_brands SET logo_type=?,logo=? WHERE workspace_id=? AND id=?');
  const forOrigin = db.prepare(`SELECT ${fields} FROM messenger_brands WHERE workspace_id=? AND (origin=? OR origin='')
    ORDER BY origin <> '' DESC LIMIT 1`);
  // A logo moved to the file store has an empty logo and its key and size: callers read it with storedFiles.load.
  const logoColumns = 'logo AS content,logo_type AS type,logo_key AS contentKey,logo_size AS contentSize';
  const logo = db.prepare(`SELECT ${logoColumns} FROM messenger_brands WHERE workspace_id=? AND id=? AND logo IS NOT NULL`);
  const defaultBrandLogo = db.prepare("SELECT id,revision FROM messenger_brands WHERE workspace_id=? AND origin='' AND logo IS NOT NULL");
  const defaultLogoImage = db.prepare(`SELECT ${logoColumns} FROM messenger_brands WHERE workspace_id=? AND origin='' AND logo IS NOT NULL`);
  const centers = db.prepare('SELECT slug,name FROM kb_centers WHERE workspace_id=? AND enabled=1 ORDER BY name COLLATE NOCASE,id');
  const helpCenterExists = db.prepare('SELECT 1 FROM kb_centers WHERE workspace_id=? AND slug=? AND enabled=1');

  const decode = ({ config, hasLogo, ...row }) => ({ ...row, ...JSON.parse(config), hasLogo: Boolean(hasLogo) });
  async function save(workspace, id, input) {
    if (typeof input?.name !== 'string' || !input.name.trim() || input.name.trim().length > 80) fail(400, 'Enter a brand name of up to 80 characters.');
    const name = input.name.trim();
    const origin = input.origin === '' ? '' : storefrontOrigin(input.origin);
    const config = brandConfig(input);
    if (typeof config.helpCenter !== 'string' || (config.helpCenter && !(await helpCenterExists.get(workspace, config.helpCenter))))
      fail(400, 'Choose a Help Center published in this workspace.');
    const file = input.logo === undefined ? undefined : input.logo === null ? null : logoBytes(input.logo);
    return transaction(async () => {
      if (id === undefined) {
        const saved = await create.get(workspace, name, origin, JSON.stringify(config), file?.type ?? null, file?.content ?? null);
        if (!saved) fail(409, 'This storefront already has a brand.');
        return decode(await get.get(workspace, saved.id));
      }
      const before = await get.get(workspace, id);
      if (!before) fail(404, 'This Messenger brand is unavailable.');
      if (before.revision !== input.revision) fail(412, 'This Messenger brand changed. Reload it before editing.');
      if (!(await update.get(name, origin, JSON.stringify(config), workspace, id))) fail(409, 'This storefront already has a brand.');
      if (file !== undefined) await updateLogo.run(file?.type ?? null, file?.content ?? null, workspace, id);
      return decode(await get.get(workspace, id));
    });
  }

  async function select(workspace, origin) {
    const row = await forOrigin.get(workspace.id, origin || '');
    if (!row) return null;
    const { id, name, theme, side, horizontal, vertical, palettes, hasLogo, helpCenter } = decode(row);
    const displayedPalettes = Object.fromEntries(Object.entries(palettes).map(([mode, palette]) =>
      [mode, { ...palette, actionText: brandActionText(palette.action) }]));
    return { id, name, theme, side, horizontal, vertical, palettes: displayedPalettes,
      ...(helpCenter && (await helpCenterExists.get(workspace.id, helpCenter)) && { helpCenter }),
      logo: hasLogo ? '/api/widget/brand-logo?workspace=' + encodeURIComponent(workspace.slug) + '&id=' + id : null };
  }
  return {
    list: async workspace => ({ brands: (await catalog.all(workspace)).map(decode), defaults: brandConfig({}), helpCenters: await centers.all(workspace) }),
    save, select, logo: (workspace, id) => logo.get(workspace, id),
    workspaceLogo: workspace => defaultLogoImage.get(workspace),
    async workspaceLogoUrl(workspace) {
      const brand = await defaultBrandLogo.get(workspace);
      return brand ? `/api/workspaces/${workspace}/logo?brand=${brand.id}&revision=${brand.revision}` : null;
    },
  };
}
