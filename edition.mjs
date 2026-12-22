// Which edition this server is: the open-source one you host yourself. Its Pro features come from a license
// (self-hosted-pro.mjs).
import { readFileSync } from 'node:fs';

export const hasPro = false;

export const selfHosted = () => true;

export const version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
