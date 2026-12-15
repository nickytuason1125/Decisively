import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RATE_CARD as card, quoteRun, quoteContest, quoteTopup, isAllowedModel,
  parseContestBrief, mapRpcError, API_TOKEN_PATTERN, QuoteError,
} from '../src/index.ts';

test('per-1,000 pricing rounds up to the cent and applies the minimum', () => {
  assert.equal(quoteRun(card, { slot: 'workhorse', path: 'byok', imageCount: 1000 }).costCents, 35);
  assert.equal(quoteRun(card, { slot: 'workhorse', path: 'managed', imageCount: 1000 }).costCents, 75);
  assert.equal(quoteRun(card, { slot: 'flagship', path: 'managed', imageCount: 2500 }).costCents, 450);
  assert.equal(quoteRun(card, { slot: 'workhorse', path: 'byok', imageCount: 1001 }).costCents, 36); // 35.035 → 36
  assert.equal(quoteRun(card, { slot: 'workhorse', path: 'byok', imageCount: 1 }).costCents, 10);    // minimum
});

test('BYOK runs bill orchestration, managed runs bill inference', () => {
  assert.equal(quoteRun(card, { slot: 'flagship', path: 'byok', imageCount: 10 }).entryType, 'run_orchestration');
  assert.equal(quoteRun(card, { slot: 'flagship', path: 'managed', imageCount: 10 }).entryType, 'run_managed_inference');
});

test('bad image counts are refused, not charged', () => {
  for (const n of [0, -5, 1.5, NaN]) {
    assert.throws(() => quoteRun(card, { slot: 'workhorse', path: 'byok', imageCount: n }), QuoteError);
  }
});

test('contest fees are flat and enforce the frame rules', () => {
  assert.equal(quoteContest(card, 'single', 50), 50);
  assert.throws(() => quoteContest(card, 'single', 51), QuoteError);
  assert.equal(quoteContest(card, 'portfolio', 5), 150);
  assert.equal(quoteContest(card, 'portfolio', 15), 150);
  assert.throws(() => quoteContest(card, 'portfolio', 4), QuoteError);
  assert.throws(() => quoteContest(card, 'portfolio', 16), QuoteError);
});

test('top-up credits face value; the 6% fee is charged on top', () => {
  assert.deepEqual(quoteTopup(card, 1500), { creditCents: 1500, feeCents: 90, chargeCents: 1590 });
  assert.deepEqual(quoteTopup(card, 7500), { creditCents: 7500, feeCents: 450, chargeCents: 7950 });
  assert.throws(() => quoteTopup(card, 1000), QuoteError);
});

test('BYOK model allowlist is per slot', () => {
  assert.equal(isAllowedModel(card, 'workhorse', 'gemini-2.5-flash'), true);
  assert.equal(isAllowedModel(card, 'workhorse', 'claude-sonnet-4-5'), false);
  assert.equal(isAllowedModel(card, 'flagship', 'anything-else'), false);
});

test('contest brief: valid input parses, unknown fields dropped', () => {
  const r = parseContestBrief({
    contest_id: 'hipa-2027', theme: 'Water', jury_profile_tag: 'hipa', format: 'single',
    min_px: 3000, max_mb: 20, require_exif: true, callback_url: 'https://contests.example/cb', extra: 1,
  });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.value.contest_id, 'hipa-2027');
    assert.equal('extra' in r.value, false);
  }
});

test('contest brief: bad input lists every problem', () => {
  const r = parseContestBrief({
    contest_id: '../etc', theme: '', format: 'triptych', min_px: 0.5, callback_url: 'http://x.test',
  });
  assert.equal(r.ok, false);
  if (!r.ok) {
    const all = r.errors.join(' | ');
    for (const s of ['contest_id may use', 'theme is required', 'jury_profile_tag is required',
                     "format must be", 'min_px', 'callback_url must use https']) {
      assert.ok(all.includes(s), `missing error: ${s} in ${all}`);
    }
  }
  assert.equal(parseContestBrief(null).ok, false);
  assert.equal(parseContestBrief([]).ok, false);
});

test('RPC SQLSTATEs map to the shared semantic codes', () => {
  assert.deepEqual(mapRpcError({ code: 'P0402', message: 'INSUFFICIENT_FUNDS' }), { code: '402_INSUFFICIENT_WALLET', http: 402 });
  assert.deepEqual(mapRpcError({ code: 'P0409', message: 'ALREADY_CLAIMED' }), { code: '409_ALREADY_CLAIMED', http: 409 });
  assert.deepEqual(mapRpcError({ code: 'P0409', message: 'RUN_ID_CONFLICT' }), { code: '409_RUN_ID_CONFLICT', http: 409 });
  assert.equal(mapRpcError({ code: '23505' }), null);
});

test('token format', () => {
  assert.ok(API_TOKEN_PATTERN.test('fc_live_' + 'A'.repeat(43)));
  assert.ok(!API_TOKEN_PATTERN.test('fc_live_short'));
  assert.ok(!API_TOKEN_PATTERN.test('fc_test_' + 'A'.repeat(43)));
});
