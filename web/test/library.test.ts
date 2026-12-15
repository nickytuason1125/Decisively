import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  counts, demoScore, exportCsv, exportNames, gradeOf, parseMarks, step, view, withMark, type LibPhoto,
} from '../src/app/library.ts';

const H = (n: number) => n.toString(16).padStart(64, '0');
const photo = (n: number, score?: number, name = `IMG_${n}.jpg`): LibPhoto => ({ hash: H(n), name, score, flags: [] });
const lib = [photo(1, 0.9), photo(2, 0.5), photo(3, 0.2), photo(4), photo(10, 0.65, 'IMG_10.jpg')];

describe('library', () => {
  it('grades by absolute thresholds, and a taught grade wins', () => {
    assert.deepEqual(lib.map((p) => gradeOf(p, {})), ['Strong', 'Mid', 'Weak', null, 'Strong']);
    assert.equal(gradeOf(lib[2], { [H(3)]: { taught: 'Strong' } }), 'Strong');
  });

  it('counts and filters', () => {
    const c = counts(lib, {});
    assert.deepEqual([c.all, c.Strong, c.Mid, c.Weak, c.ungraded], [5, 2, 1, 1, 1]);
    assert.deepEqual(view(lib, {}, 'Strong', 'score').map((p) => p.hash), [H(1), H(10)]);
    assert.deepEqual(view(lib, {}, 'ungraded', 'score').map((p) => p.hash), [H(4)]);
  });

  it('sorts by score, name (natural) and stars', () => {
    assert.deepEqual(view(lib, {}, 'all', 'score').map((p) => p.hash), [H(1), H(10), H(2), H(3), H(4)]);
    assert.deepEqual(view(lib, {}, 'all', 'name').map((p) => p.name), ['IMG_1.jpg', 'IMG_2.jpg', 'IMG_3.jpg', 'IMG_4.jpg', 'IMG_10.jpg']);
    assert.equal(view(lib, { [H(3)]: { stars: 5 } }, 'all', 'stars')[0].hash, H(3));
  });

  it('stars never change a grade', () => {
    const marks = withMark({}, H(3), { stars: 5 });
    assert.equal(gradeOf(lib[2], marks), 'Weak');
  });

  it('withMark sets, clears and drops empty entries', () => {
    let m = withMark({}, H(1), { stars: 4, taught: 'Mid' });
    assert.deepEqual(m[H(1)], { stars: 4, taught: 'Mid' });
    m = withMark(m, H(1), { stars: null });
    assert.deepEqual(m[H(1)], { taught: 'Mid' });
    m = withMark(m, H(1), { taught: null });
    assert.deepEqual(m, {});
  });

  it('parseMarks survives garbage and drops bad entries', () => {
    assert.deepEqual(parseMarks(null), {});
    assert.deepEqual(parseMarks('not json'), {});
    assert.deepEqual(parseMarks('[1,2]'), {});
    assert.deepEqual(parseMarks(JSON.stringify({
      [H(1)]: { stars: 3, taught: 'Weak' }, [H(2)]: { stars: 9 }, nothex: { stars: 1 }, [H(3)]: { taught: 'Great' }, [H(4)]: 5,
    })), { [H(1)]: { stars: 3, taught: 'Weak' } });
  });

  it('demo scores are stable and in range', () => {
    for (let i = 0; i < 50; i++) {
      const s = demoScore(H(i * 977 + 1) .replace(/^0+/, '').padStart(64, 'a'));
      assert.ok(s >= 0.2 && s <= 0.9);
    }
    assert.equal(demoScore(H(255)), demoScore(H(255)));
  });

  it('exports CSV with quoting, and plain names', () => {
    const rows = [{ ...photo(1, 0.9, 'a,"b".jpg'), note: 'Nice, "light"' }, photo(2, 0.5)];
    const csv = exportCsv(rows, { [H(1)]: { stars: 5 } });
    assert.equal(csv, 'filename,grade,score,stars,note\n"a,""b"".jpg",Strong,90,5,"Nice, ""light"""\nIMG_2.jpg,Mid,50,,\n');
    assert.equal(exportNames(rows), 'a,"b".jpg\nIMG_2.jpg');
  });

  it('step stays inside the list', () => {
    assert.equal(step(0, -1, 5), 0);
    assert.equal(step(4, 1, 5), 4);
    assert.equal(step(2, 1, 5), 3);
  });
});
