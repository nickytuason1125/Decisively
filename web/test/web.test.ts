import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_RATE_CARD, parseContestBrief } from '../../billing/shared/src/index.ts';
import { briefFor, contests, daysLeft, matchDeepLink } from '../src/data/contests.ts';
import { clearByok, keyProblem, loadByok, maskKey, saveByok } from '../src/lib/byok.ts';
import { bucketFor, complianceIssues, jpegHasExif } from '../src/lib/grading.ts';
import { DEFAULT_SEASON, formatUsd, perShootCents, yearOfShoots } from '../src/lib/savings.ts';
import { pool, readSse } from '../src/lib/stream.ts';

const card = DEFAULT_RATE_CARD;

describe('savings calculator', () => {
  it('prices a shoot from the rate card, not from copy', () => {
    // workhorse managed 75¢ per 1000 frames
    assert.equal(perShootCents(card, 3000, false), 225);       // 75¢ per 1,000 frames
    assert.ok(perShootCents(card, 3000, true) < perShootCents(card, 3000, false));
    assert.equal(perShootCents(card, 0, false), 0);
  });

  it('charges nothing in off-season months while the subscription still bills', () => {
    const r = yearOfShoots(card, { shootsPerMonth: 4, rawsPerShoot: 2500, activeMonths: DEFAULT_SEASON, byok: false, competitorMonthlyCents: 5500 });
    assert.equal(r.offMonths, 3);
    assert.deepEqual([r.monthlyCents[0], r.monthlyCents[1], r.monthlyCents[11]], [0, 0, 0]);
    assert.equal(r.firstcutYearCents, r.perShootCents * 4 * 9);
    assert.equal(r.competitorYearCents, 66000);
    assert.equal(r.savedYearCents, 66000 - r.firstcutYearCents);
  });

  it('zero shoots costs zero', () => {
    const r = yearOfShoots(card, { shootsPerMonth: 0, rawsPerShoot: 6000, activeMonths: DEFAULT_SEASON, byok: false, competitorMonthlyCents: 5500 });
    assert.equal(r.firstcutYearCents, 0);
  });

  it('formats money', () => {
    assert.equal(formatUsd(66000), '$660');
    assert.equal(formatUsd(225), '$2.25');
    assert.equal(formatUsd(-150), '−$1.50');
    assert.equal(formatUsd(123456, { whole: true }), '$1,235');
  });
});

describe('contest directory', () => {
  it('every brief passes the same validator the Worker uses', () => {
    for (const c of contests()) for (const f of c.formats) {
      const r = parseContestBrief(briefFor(c, f));
      assert.ok(r.ok, `${c.contest_id}/${f}: ${!r.ok ? r.error : ''}`);
    }
  });

  it('ships no invented deadlines or prizes', () => {
    for (const c of contests()) { assert.equal(c.deadline, null); assert.equal(c.prize_pool, null); }
  });

  it('counts days to the end of the deadline day, UTC', () => {
    const c = { ...contests()[0], deadline: '2027-01-10' };
    assert.equal(daysLeft(c, Date.parse('2027-01-09T12:00:00Z')), 2);
    assert.equal(daysLeft(c, Date.parse('2027-01-10T23:00:00Z')), 1);
    assert.equal(daysLeft(c, Date.parse('2027-01-11T00:00:01Z')), -1);   // closed, not "closes today"
    assert.equal(daysLeft(c, Date.parse('2027-01-12T00:00:01Z')), -2);
    assert.equal(daysLeft({ ...c, deadline: null }), null);
  });

  it('builds the desktop deep link', () => {
    const c = contests().find((x) => x.contest_id === 'world-press-photo')!;
    assert.equal(matchDeepLink(c), 'firstcut://contest-match?contest_id=world-press-photo&jury_profile=wpp_documentary');
  });
});

describe('grading', () => {
  it('uses the app’s absolute thresholds', () => {
    assert.equal(bucketFor(0.6), 'Strong');
    assert.equal(bucketFor(0.5999), 'Mid');
    assert.equal(bucketFor(0.41), 'Mid');
    assert.equal(bucketFor(0.4099), 'Weak');
  });

  it('flags contest rule breaks', () => {
    const rules = { min_px: 2500, max_mb: 5, require_exif: true };
    assert.deepEqual(complianceIssues(rules, { width: 4000, height: 3000, bytes: 1_000_000, hasExif: true }), []);
    assert.equal(complianceIssues(rules, { width: 2000, height: 1500, bytes: 6 * 1048576, hasExif: false }).length, 3);
    assert.deepEqual(complianceIssues({ min_px: null, max_mb: null, require_exif: false }, { width: 10, height: 10, bytes: 1e9, hasExif: false }), []);
  });

  it('finds EXIF in a JPEG header', () => {
    const exif = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
    const jfifOnly = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xda, 0x00, 0x02]);
    assert.equal(jpegHasExif(exif), true);
    assert.equal(jpegHasExif(jfifOnly), false);
    assert.equal(jpegHasExif(new Uint8Array([0x89, 0x50])), false);
  });
});

describe('own AI keys', () => {
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };

  it('catches a key from the wrong provider', () => {
    assert.match(keyProblem('anthropic', 'AIzaSyabc')!, /sk-ant-/);
    assert.equal(keyProblem('gemini', 'AIzaSyabc'), null);
    assert.ok(keyProblem('openrouter', ''));
  });

  it('keeps the key in session storage unless remembered', () => {
    const s = store(), l = store();
    saveByok(s, l, { provider: 'gemini', key: ' AIzaKEY12345 ', autoFallback: true, remember: false });
    assert.equal(l.m.size, 0);
    assert.equal(loadByok(s, l)!.key, 'AIzaKEY12345');
    saveByok(s, l, { provider: 'gemini', key: 'AIzaKEY12345', autoFallback: true, remember: true });
    assert.equal(s.m.size, 0);
    assert.equal(l.m.size, 1);
    clearByok(s, l);
    assert.equal(loadByok(s, l), null);
    assert.equal(maskKey('sk-ant-abcdef1234'), 'sk-a…1234');
  });
});

describe('streams', () => {
  it('parses SSE split across arbitrary chunks', async () => {
    const text = 'event: start\ndata: {"total":2}\n\n: keepalive\n\nevent: score\r\ndata: {"key":"a",\ndata: "score":0.7}\n\ndata: plain\n\n';
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7)); c.close(); } });
    const out = [];
    for await (const e of readSse(body)) out.push(e);
    assert.deepEqual(out, [
      { event: 'start', data: '{"total":2}' },
      { event: 'score', data: '{"key":"a",\n"score":0.7}' },
      { event: 'message', data: 'plain' },
    ]);
  });

  it('a CRLF split between chunks is one line break', async () => {
    const parts = ['event: a\r', '\ndata: 1\r', '\n\r', '\n'];
    const body = new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); } });
    const out = [];
    for await (const e of readSse(body)) out.push(e);
    assert.deepEqual(out, [{ event: 'a', data: '1' }]);
  });

  it('pool keeps order and never exceeds the limit', async () => {
    let live = 0, peak = 0;
    const r = await pool([5, 1, 4, 2, 3], 2, async (n) => { live++; peak = Math.max(peak, live); await new Promise((ok) => setTimeout(ok, n)); live--; return n * 10; });
    assert.deepEqual(r, [50, 10, 40, 20, 30]);
    assert.equal(peak, 2);
  });
});
