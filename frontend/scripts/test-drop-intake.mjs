import assert from 'node:assert/strict';
import { mergeDropped, shouldOpenPicker, nativeArrivedFor, dropCullTarget, parentDir, emptyDropMessage } from '../src/lib/dropIntake.ts';

assert.deepEqual(mergeDropped([], ['a', 'b']), ['a', 'b']);
assert.deepEqual(mergeDropped(['a', 'b'], ['b', 'c']), ['a', 'b', 'c']);     // merge, no dupes, order kept
assert.deepEqual(mergeDropped(['C:\\x\\A.jpg'], ['c:\\x\\a.JPG']), ['C:\\x\\A.jpg']);  // Windows case-insensitive
assert.equal(shouldOpenPicker(true), false);    // native paths arrived → preview only
assert.equal(shouldOpenPicker(false), true);    // plain browser → picker fallback
// native result lands AFTER the HTML drop (t0=1000, native at 1100) -> suppress picker
assert.equal(nativeArrivedFor(1000, 1100), true);
// native result lands BEFORE the HTML drop, well over the old 50 ms slack -> still suppress
assert.equal(nativeArrivedFor(1000, 700), true);
// plain browser: native never arrives
assert.equal(nativeArrivedFor(1000, 0), false);
// stale arrival from an earlier drop does not suppress this one
assert.equal(nativeArrivedFor(10000, 1000), false);
// ticked photos group by parent folder, exactly as given
const t = dropCullTarget(['C:\\a\\1.jpg', 'C:\\b\\2.jpg', 'C:\\a\\3.jpg', '/x/y/4.jpg']);
assert.deepEqual(t.folders, ['C:\\a', 'C:\\b', '/x/y']);
assert.deepEqual(t.explicit['C:\\a'], ['C:\\a\\1.jpg', 'C:\\a\\3.jpg']);
assert.equal(t.count, 4);
// drive roots keep their separator; deeper paths unchanged
assert.equal(parentDir('E:\\x.ARW'), 'E:\\');
assert.equal(parentDir('E:/x.ARW'), 'E:/');
assert.equal(parentDir('C:\\a\\b.jpg'), 'C:\\a');
assert.equal(parentDir('/x.jpg'), '/');
assert.equal(dropCullTarget(['E:\\x.ARW']).folders[0], 'E:\\');
assert.match(emptyDropMessage(0, 2), /folders inside it aren't opened/);
assert.match(emptyDropMessage(3, 0), /3 other files skipped/);
assert.equal(emptyDropMessage(0, 0), 'No photos in what you dropped');
console.log('drop-intake: ok');
