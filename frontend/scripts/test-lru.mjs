import assert from 'node:assert/strict';
import { lruSetRecord, BoundedSet } from '../src/lib/lru.ts';

// lruSetRecord caps size and evicts oldest entry
let rec = {};
rec = lruSetRecord(rec, 'a', 1, 3);
rec = lruSetRecord(rec, 'b', 2, 3);
rec = lruSetRecord(rec, 'c', 3, 3);
assert.deepEqual(Object.keys(rec), ['a', 'b', 'c']);

rec = lruSetRecord(rec, 'd', 4, 3);
assert.deepEqual(Object.keys(rec), ['b', 'c', 'd']);

// Re-inserting an existing key refreshes its recency
rec = lruSetRecord(rec, 'b', 20, 3);
assert.deepEqual(Object.keys(rec), ['c', 'd', 'b']);
assert.equal(rec.b, 20);

// BoundedSet caps size and refreshes on re-add
const bs = new BoundedSet(2);
bs.add('x');
bs.add('y');
assert.equal(bs.size, 2);
bs.add('x'); // refresh x so y is oldest
bs.add('z');
assert.equal(bs.size, 2);
assert.equal(bs.has('x'), true);
assert.equal(bs.has('z'), true);
assert.equal(bs.has('y'), false);

console.log('lru: ok');
