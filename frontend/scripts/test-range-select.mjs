import assert from 'node:assert/strict';
import { applyClick } from '../src/lib/rangeSelect.ts';

const order = ['a', 'b', 'c', 'd', 'e'];
const S = (...xs) => new Set(xs);
const none = { shift: false, ctrl: false };

// plain click toggles and sets anchor
let r = applyClick(S(), order, null, 'b', none);
assert.deepEqual([...r.selected], ['b']); assert.equal(r.anchor, 'b');
r = applyClick(S('b'), order, 'b', 'b', none);
assert.deepEqual([...r.selected], []);

// shift extends forward and backward to the anchor's state (ticked)
r = applyClick(S('b'), order, 'b', 'd', { shift: true, ctrl: false });
assert.deepEqual([...r.selected].sort(), ['b', 'c', 'd']); assert.equal(r.anchor, 'b');
r = applyClick(S('d'), order, 'd', 'a', { shift: true, ctrl: false });
assert.deepEqual([...r.selected].sort(), ['a', 'b', 'c', 'd']);

// shift range UNticks when the anchor is unticked
r = applyClick(S('a', 'b', 'c', 'd', 'e'), order, 'b', 'b', none);   // untick b → anchor b
r = applyClick(r.selected, order, r.anchor, 'd', { shift: true, ctrl: false });
assert.deepEqual([...r.selected].sort(), ['a', 'e']);

// shift with no anchor, or a stale anchor, acts as a plain click
r = applyClick(S(), order, null, 'c', { shift: true, ctrl: false });
assert.deepEqual([...r.selected], ['c']);
r = applyClick(S(), order, 'zzz', 'c', { shift: true, ctrl: false });
assert.deepEqual([...r.selected], ['c']);

// ctrl toggles one and moves the anchor
r = applyClick(S('a', 'b'), order, 'a', 'b', { shift: false, ctrl: true });
assert.deepEqual([...r.selected], ['a']); assert.equal(r.anchor, 'b');

// input set is not mutated
const before = S('a');
applyClick(before, order, 'a', 'c', { shift: true, ctrl: false });
assert.deepEqual([...before], ['a']);
console.log('range-select: ok');
