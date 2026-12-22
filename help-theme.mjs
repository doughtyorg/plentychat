import { helpColorForeground, helpCustomColor, helpThemes } from './public/article-content.js';

export const helpColorPath = /^\/help\/colors\/([0-9a-f]{6})\.css$/;

export function publicHelpTheme(theme) {
  const color = helpCustomColor(theme);
  if (color) return {
    className: 'theme-custom',
    stylesheet: `<link rel="stylesheet" href="/help/colors/${color.slice(1).toLowerCase()}.css">`,
  };
  return { className: 'theme-' + (Object.hasOwn(helpThemes, theme) ? theme : 'indigo'), stylesheet: '' };
}

export function helpColorStylesheet(hex) {
  const color = '#' + hex.toUpperCase();
  const foreground = helpColorForeground(color);
  // Use the brand color for accents on light pages when it can carry readable text.
  const accent = foreground === '#fff' ? color : '#333';
  return `.help-site.theme-custom { --help-brand: ${color}; --help-on-brand: ${foreground}; --accent: ${accent}; }\n`;
}
