import assert from 'node:assert/strict';
import { cullScope, isAppOutput } from '../src/lib/cullScope.ts';

const g = [
  'C:\\D\\OKA\\a.jpg', 'C:\\D\\OKA\\b.jpg',
  'C:\\D\\OKA\\OKA202425\\c.jpg',
  'C:\\D\\JPN 2024\\d.jpg', 'C:\\D\\JPN 2024\\e.jpg',
  'C:\\D\\JPN 2024\\Final_Portfolio\\d_purist.jpg',
  'C:\\D\\JPN 2024\\cache\\contact_sheets\\sheet.jpg',
  'C:\\D\\OKA\\Final_Portfolio\\Story_1\\01_opener_a.jpg',
];

// The live bug: OKA open, gallery spans the library -> every library photo culls.
const s = cullScope(g, 'C:\\D\\OKA');
assert.equal(s.count, 5);
assert.equal(s.folders[0], 'C:\\D\\OKA');
assert.deepEqual(new Set(s.folders), new Set(['C:\\D\\OKA', 'C:\\D\\OKA\\OKA202425', 'C:\\D\\JPN 2024']));
assert.equal(s.explicit['C:\\D\\OKA'], undefined);            // open folder: in full
assert.deepEqual(s.explicit['C:\\D\\JPN 2024'], ['C:\\D\\JPN 2024\\d.jpg', 'C:\\D\\JPN 2024\\e.jpg']);

// App output never culls.
assert.equal(isAppOutput('C:\\D\\JPN 2024\\Final_Portfolio\\x.jpg'), true);
assert.equal(isAppOutput('C:\\D\\JPN 2024\\x.jpg'), false);

// Fresh folder not yet in the gallery still culls.
const n = cullScope([], 'C:\\D\\New');
assert.deepEqual(n.folders, ['C:\\D\\New']);
assert.equal(n.count, 0);

console.log('cull-scope: ok');

// Open folder spelled differently from the catalog: still ONE entry, in full.
const v = cullScope(['C:\\D\\OKA\\a.jpg', 'C:\\D\\JPN\\d.jpg'], 'c:/d/oka/');
assert.equal(v.folders.length, 2);
assert.equal(v.explicit['C:\\D\\OKA'], undefined);
console.log('cull-scope (path spelling): ok');
