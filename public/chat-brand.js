export function brandActionText(color) {
  const channels = color.slice(1).match(/../g).map(pair => {
    const value = Number.parseInt(pair, 16) / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  });
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722 > .179 ? '#000000' : '#ffffff';
}

export function setChatPalette(root, mode, palette) {
  root.dataset.brandTheme = mode;
  for (const [variable, value] of Object.entries({
    '--accent': palette.action, '--brand-action-text': palette.actionText,
    '--brand-surface': palette.surface, '--page': palette.background, '--ink': palette.text,
  })) root.style.setProperty(variable, value);
}

const hexColor = /^#[0-9a-f]{6}$/i;
const paletteKeys = ['action', 'actionText', 'surface', 'background', 'text'];
let paintedColors = null;
let followsSystem = false;

// Colors only, so the panel can paint in the brand before the rest of its config arrives.
// Safe to call again with the same brand: it keeps one listener for the system theme.
export function applyChatColors(brand) {
  const preferred = matchMedia('(prefers-color-scheme: dark)');
  paintedColors = brand;
  function apply() {
    const mode = paintedColors.theme === 'system' ? preferred.matches ? 'dark' : 'light' : paintedColors.theme;
    const palette = paintedColors.palettes?.[mode];
    if (palette) setChatPalette(document.documentElement, mode, palette);
  }
  apply();
  if (brand.theme === 'system' && !followsSystem) {
    followsSystem = true;
    preferred.addEventListener('change', () => { if (paintedColors.theme === 'system') apply(); });
  }
}

// embed.js passes the launcher's brand colors in the frame URL's fragment. Anything else in
// there is ignored: only known themes and #rrggbb colors are used.
export function colorsFromFragment(hash) {
  try {
    const brand = JSON.parse(new URLSearchParams(hash.slice(1)).get('brand') || 'null');
    if (!brand || !['light', 'dark', 'system'].includes(brand.theme)) return null;
    const modes = brand.theme === 'system' ? ['light', 'dark'] : [brand.theme];
    const palettes = {};
    for (const mode of modes) {
      const palette = brand.palettes?.[mode];
      if (!palette || !paletteKeys.every(key => hexColor.test(palette[key]))) return null;
      palettes[mode] = Object.fromEntries(paletteKeys.map(key => [key, palette[key]]));
    }
    return { theme: brand.theme, palettes };
  } catch {
    return null;
  }
}

export function applyChatBrand(brand) {
  const mark = document.querySelector('.chat-header .brand-mark');
  if (brand.logo) {
    const logo = document.createElement('img');
    logo.src = brand.logo;
    logo.alt = '';
    mark.append(logo);
  }
  applyChatColors(brand);
}
