// The names of files kept in the file store: a kind ("chat-images") and a random UUID. The Cloudflare Worker's
// file bridge imports this too, so it needs no Node.js modules.
export const fileKeyPattern = /^[a-z][a-z-]{0,39}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
