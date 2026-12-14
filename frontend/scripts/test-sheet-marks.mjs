import assert from 'node:assert/strict';
import { sheetMark, frameNumber } from '../src/lib/sheetMarks.ts';

assert.equal(sheetMark(5), 'keep');
assert.equal(sheetMark(4), 'keep');
assert.equal(sheetMark(3), null);
assert.equal(sheetMark(2), null);
assert.equal(sheetMark(1), 'reject');
assert.equal(sheetMark(0), null);
assert.equal(sheetMark(undefined), null);
assert.equal(sheetMark(null), null);
assert.equal(sheetMark(NaN), null);

assert.equal(frameNumber(0), '01');
assert.equal(frameNumber(8), '09');
assert.equal(frameNumber(98), '99');
assert.equal(frameNumber(99), '100');
assert.equal(frameNumber(999), '1000');
console.log('sheet-marks ok');
