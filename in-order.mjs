// Array helpers for callbacks that wait for the database: each item's callback finishes before the next one starts,
// as the synchronous array methods did. A missing array (from `rows?.map`) gives undefined, as `?.` does.

/**
 * @param {(...args: any[]) => Promise<any>} callback
 */
export async function mapInOrder(items, callback) {
  if (items == null) return undefined;
  const results = [];
  let index = 0;
  for (const item of items) results.push(await callback(item, index++, items));
  return results;
}

/**
 * @param {(...args: any[]) => Promise<any>} callback
 */
export async function flatMapInOrder(items, callback) {
  const mapped = await mapInOrder(items, callback);
  return mapped?.flat();
}

/**
 * @param {(...args: any[]) => Promise<any>} callback
 */
export async function forEachInOrder(items, callback) {
  await mapInOrder(items, callback);
}

/**
 * @param {(...args: any[]) => Promise<any>} callback
 */
export async function filterInOrder(items, callback) {
  if (items == null) return undefined;
  const kept = [];
  let index = 0;
  for (const item of items) if (await callback(item, index++, items)) kept.push(item);
  return kept;
}

/**
 * @param {(...args: any[]) => Promise<any>} callback
 */
export async function findInOrder(items, callback) {
  if (items == null) return undefined;
  let index = 0;
  for (const item of items) if (await callback(item, index++, items)) return item;
  return undefined;
}

/**
 * @param {(...args: any[]) => Promise<any>} callback
 */
export async function someInOrder(items, callback) {
  if (items == null) return undefined;
  let index = 0;
  for (const item of items) if (await callback(item, index++, items)) return true;
  return false;
}

/**
 * @param {(...args: any[]) => Promise<any>} callback
 */
export async function everyInOrder(items, callback) {
  if (items == null) return undefined;
  let index = 0;
  for (const item of items) if (!(await callback(item, index++, items))) return false;
  return true;
}
