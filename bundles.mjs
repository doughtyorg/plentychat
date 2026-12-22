// The browser bundles the server sends: the desk (in production), the Messenger loader and the article editor.
// package-release.sh builds them into the release (scripts/build-bundles.mjs), so a production process reads them
// from public/.bundles instead of running esbuild; without them (development, tests) the server builds them the
// first time they are asked for. Both go through buildBundle, so they come out the same.
import { fileURLToPath } from 'node:url';

const source = name => fileURLToPath(new URL(`./public/${name}`, import.meta.url));

// The article editor stays a lazy, separately bundled import, so tiptap isn't in the desk bundle.
const lazyArticleEditor = { name: 'lazy-article-editor', setup(bundler) {
  bundler.onResolve({ filter: /^\.\/article-editor\.js$/ }, () => ({ path: './article-editor.js', external: true }));
} };

export const bundles = {
  'desk.js': { entryPoints: [source('desk.js')], format: 'esm', plugins: [lazyArticleEditor] },
  'embed.js': { entryPoints: [source('embed.js')], format: 'iife' },
  'article-editor.js': { entryPoints: [source('article-editor.js')], format: 'esm' },
};

/** @param {keyof typeof bundles} name @returns {Promise<Uint8Array>} */
export async function buildBundle(name) {
  const { build } = await import('esbuild');
  const result = await build({ ...bundles[name], bundle: true, write: false, minify: true });
  return result.outputFiles[0].contents;
}
