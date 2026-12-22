import assert from 'node:assert/strict';
import { test } from 'node:test';
import { everyInOrder, filterInOrder, findInOrder, flatMapInOrder, forEachInOrder, mapInOrder, someInOrder } from '../in-order.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('each callback finishes before the next starts, with the array methods’ arguments and results', async () => {
  const log = [];
  const items = [3, 1, 2];
  const slow = async (item, index, array) => {
    log.push('start ' + item);
    await tick();
    log.push('end ' + item);
    assert.equal(array, items);
    return item * 10 + index;
  };
  assert.deepEqual(await mapInOrder(items, slow), [30, 11, 22]);
  assert.deepEqual(log, ['start 3', 'end 3', 'start 1', 'end 1', 'start 2', 'end 2']);
  assert.deepEqual(await flatMapInOrder(items, async item => [item, item]), [3, 3, 1, 1, 2, 2]);
  const seen = [];
  assert.equal(await forEachInOrder(items, async item => { await tick(); seen.push(item); }), undefined);
  assert.deepEqual(seen, items);
  assert.deepEqual(await filterInOrder(items, async item => item > 1), [3, 2]);
  assert.equal(await findInOrder(items, async item => item < 3), 1);
  assert.equal(await findInOrder(items, async item => item > 5), undefined);
});

test('some and every stop at the first answer that decides them', async () => {
  const asked = [];
  const ask = answer => async item => { asked.push(item); return answer(item); };
  assert.equal(await someInOrder([1, 2, 3], ask(item => item === 2)), true);
  assert.deepEqual(asked.splice(0), [1, 2]);
  assert.equal(await everyInOrder([1, 2, 3], ask(item => item < 2)), false);
  assert.deepEqual(asked.splice(0), [1, 2]);
  assert.equal(await someInOrder([], ask(() => true)), false);
  assert.equal(await everyInOrder([], ask(() => false)), true);
});

test('a missing array gives undefined, as optional chaining does', async () => {
  for (const helper of [mapInOrder, flatMapInOrder, filterInOrder, findInOrder, someInOrder, everyInOrder])
    assert.equal(await helper(undefined, async () => true), undefined);
  assert.equal(await forEachInOrder(null, async () => true), undefined);
});
