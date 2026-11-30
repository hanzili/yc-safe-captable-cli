import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeLiquidationWaterfall,
  evaluateWaterfallAtExit,
  formatCapTableMarkdown,
  formatWaterfallMarkdown,
  solveCapTable,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin/cli.js');
const SAFE_SAMPLE = path.join(ROOT, 'samples/series_a_stacked_safes.json');
const WATERFALL_SAMPLE = path.join(ROOT, 'samples/exit_waterfall.json');

test('Stacked YC Post-Money SAFEs hit exact pre-round ownership percentages (inv / cap)', () => {
  const res = solveCapTable({
    pricedRoundEnabled: true,
    preMoneyValuation: 25_000_000,
    newInvestment: 5_000_000,
    targetPostPoolPct: 10,
    poolShuffle: 'pre_money',
    existingIssuedOptions: 0,
    existingUnallocatedPool: 0,
    founders: [{ name: 'Founder', shares: 10_000_000 }],
    instruments: [
      { id: 's1', name: 'SAFE 1', type: 'post_money_safe', investment: 1_000_000, valuationCap: 10_000_000, discountPct: 0 },
      { id: 's2', name: 'SAFE 2', type: 'post_money_safe', investment: 1_500_000, valuationCap: 15_000_000, discountPct: 0 },
    ],
  });

  assert.equal(res.converged, true);
  // By definition of YC Post-Money SAFE, each cap-converting SAFE gets exact (investment / valuationCap) of pre-round Company Capitalization!
  assert.ok(Math.abs(res.convertedInstruments[0].preRoundSafePct - 10.0) < 0.001);
  assert.ok(Math.abs(res.convertedInstruments[1].preRoundSafePct - 10.0) < 0.001);
  // Iterative option pool shuffle must hit exact 10.00% post-money unallocated ESOP pool
  assert.ok(Math.abs(res.unallocatedPoolPct - 10.0) < 0.001);
  // Lead investor buys $5M / ($25M + $5M) = 16.6667% of post-money
  assert.ok(Math.abs(res.leadTotalPct - 16.6667) < 0.01);
});

test('Iterative Series A Option Pool Shuffle converges exact target post-money ESOP % and quantifies shuffle dilution', () => {
  const input = JSON.parse(fs.readFileSync(SAFE_SAMPLE, 'utf8'));
  const res = solveCapTable(input);

  assert.equal(res.converged, true);
  // Must hit exact 10.00% target unallocated pool post-money
  assert.ok(
    Math.abs(res.unallocatedPoolPct - 10.0) < 0.001,
    `Expected 10.00% unallocated pool, got ${res.unallocatedPoolPct}%`
  );
  // Pre-money shuffle dilutes founders more than post-money pool expansion
  assert.ok(res.shuffleDilutionPct > 0);
  assert.ok(res.founderPctWithoutShuffle > res.founderTotalPct);

  // Sum of post-money rows must equal 100%
  const sumPct = res.rows.reduce((s, r) => s + r.postMoneyPct, 0);
  assert.ok(Math.abs(sumPct - 100) < 0.05, `Expected 100%, got ${sumPct}`);
});

test('Convertible note accrues simple/compound interest and converts via discount when cap is above round', () => {
  const input = JSON.parse(fs.readFileSync(SAFE_SAMPLE, 'utf8'));
  const res = solveCapTable(input);

  const note = res.convertedInstruments.find((c) => c.id === 'bridge_note');
  // $500k * (1 + 6% * 12/12) = $530,000 accrued; $30M cap > $24M pre-money so 20% discount wins
  assert.equal(note.accruedAmount, 530000);
  assert.equal(note.conversionMethod, 'Discount');
  assert.ok(Math.abs(note.conversionPrice - res.sharePrice * 0.8) < 1e-4);
});

test('YC Pro-Rata Side Letter allocates exact pro-rata USD and shares in priced round', () => {
  const input = JSON.parse(fs.readFileSync(SAFE_SAMPLE, 'utf8'));
  const res = solveCapTable(input);

  const preseed = res.convertedInstruments.find((c) => c.id === 'yc_preseed');
  assert.equal(preseed.proRataRight, true);
  // $800k / $8M cap = 10% pre-round SAFE share => 10% of $6M Series A = $600,000 pro-rata right
  assert.ok(Math.abs(preseed.preRoundSafePct - 10.0) < 0.01);
  assert.ok(Math.abs(preseed.proRataAllocationUsd - 600000) < 50);
  assert.ok(preseed.proRataShares > 0);

  const note = res.convertedInstruments.find((c) => c.id === 'bridge_note');
  assert.equal(note.proRataAllocationUsd, 0);
});

test('Standalone Post-Money SAFE mode (pricedRoundEnabled: false) works without priced round', () => {
  const res = solveCapTable({
    pricedRoundEnabled: false,
    founders: [{ name: 'Alice', shares: 9_000_000 }],
    existingUnallocatedPool: 1_000_000,
    instruments: [
      { name: 'YC SAFE', type: 'post_money_safe', investment: 500_000, valuationCap: 5_000_000, discountPct: 0 },
    ],
  });
  assert.equal(res.converged, true);
  assert.ok(Math.abs(res.safeTotalPct - 10.0) < 0.01);
  assert.equal(res.leadShares, 0);
});

test('Waterfall: 1x Non-Participating Preferred takes preference below threshold and converts above', () => {
  const tranches = [
    { id: 'a', name: 'Series A', seniority: 1, invested: 5_000_000, ownershipPct: 20, multiple: 1, participating: false },
  ];

  // Below $25M ($5M / 20%): takes $5M pref
  const low = evaluateWaterfallAtExit(15_000_000, tranches);
  assert.equal(low.stakeholders[0].convertedToCommon, false);
  assert.equal(low.stakeholders[0].payout, 5_000_000);
  assert.equal(low.commonPayout, 10_000_000);

  // Above $25M: converts to 20% common ($8M > $5M)
  const high = evaluateWaterfallAtExit(40_000_000, tranches);
  assert.equal(high.stakeholders[0].convertedToCommon, true);
  assert.equal(high.stakeholders[0].payout, 8_000_000);
  assert.equal(high.commonPayout, 32_000_000);
});

test('Waterfall: 2x Non-Participating Senior Preferred enforces seniority and pari-passu junior tier', () => {
  const input = JSON.parse(fs.readFileSync(WATERFALL_SAMPLE, 'utf8'));
  // At $20M exit: Series B has Seniority 1 with $15M * 2x = $30M claim -> takes all $20M!
  const distressed = evaluateWaterfallAtExit(20_000_000, input.tranches);
  const sb = distressed.stakeholders.find((s) => s.id === 'series_b');
  const sa = distressed.stakeholders.find((s) => s.id === 'series_a');
  assert.equal(sb.payout, 20_000_000);
  assert.equal(sa.payout, 0);
  assert.equal(distressed.commonPayout, 0);

  // At $34M exit: Series B takes $30M pref; remaining $4M splits pari-passu between Seniority 2 claims ($6M Series A + $2M Seed = $8M) -> $3M / $1M
  const partial = evaluateWaterfallAtExit(34_000_000, input.tranches);
  assert.equal(partial.stakeholders.find((s) => s.id === 'series_b').payout, 30_000_000);
  assert.equal(partial.stakeholders.find((s) => s.id === 'series_a').payout, 3_000_000);
  assert.equal(partial.stakeholders.find((s) => s.id === 'seed_pref').payout, 1_000_000);
  assert.equal(partial.commonPayout, 0);
});

test('Waterfall: Participating Preferred respects participation cap and converts to common above cap crossover', () => {
  const tranches = [
    {
      id: 'p1',
      name: 'Series A (1x Part, 3x Cap)',
      seniority: 1,
      invested: 5_000_000,
      ownershipPct: 20,
      multiple: 1,
      participating: true,
      participationCapMultiple: 3, // $15M max participating payout
    },
  ];

  // At $40M: $5M pref + 20% * $35M = $12M (below $15M cap, better than $8M converted)
  const mid = evaluateWaterfallAtExit(40_000_000, tranches);
  assert.equal(mid.stakeholders[0].convertedToCommon, false);
  assert.equal(mid.stakeholders[0].payout, 12_000_000);
  assert.equal(mid.commonPayout, 28_000_000);

  // At $65M: $5M + 20%*$60M = $17M -> capped at $15M (still better than 20%*$65M = $13M converted)
  const capped = evaluateWaterfallAtExit(65_000_000, tranches);
  assert.equal(capped.stakeholders[0].convertedToCommon, false);
  assert.equal(capped.stakeholders[0].payout, 15_000_000);
  assert.equal(capped.commonPayout, 50_000_000);

  // At $80M: converting yields 20% * $80M = $16M > $15M cap -> rationally converts!
  const converted = evaluateWaterfallAtExit(80_000_000, tranches);
  assert.equal(converted.stakeholders[0].convertedToCommon, true);
  assert.equal(converted.stakeholders[0].payout, 16_000_000);
  assert.equal(converted.commonPayout, 64_000_000);
});

test('Waterfall conserves 100% of exit proceeds across every scenario', () => {
  const input = JSON.parse(fs.readFileSync(WATERFALL_SAMPLE, 'utf8'));
  const res = computeLiquidationWaterfall(input);
  assert.equal(res.scenarios.length, 3);
  for (const sc of res.scenarios) {
    assert.ok(
      Math.abs(sc.totalDistributed - sc.exitValuation) < 0.05,
      `Proceeds conservation failed at ${sc.exitValuation}: distributed ${sc.totalDistributed}`
    );
  }
});

test('Markdown formatters and CLI convert/waterfall commands execute cleanly', () => {
  const capRes = solveCapTable(JSON.parse(fs.readFileSync(SAFE_SAMPLE, 'utf8')));
  const capMd = formatCapTableMarkdown(capRes);
  assert.ok(capMd.includes('Pre-Money Option Pool Shuffle'));
  assert.ok(capMd.includes('Converting SAFEs & Notes'));

  const wfRes = computeLiquidationWaterfall(JSON.parse(fs.readFileSync(WATERFALL_SAMPLE, 'utf8')));
  const wfMd = formatWaterfallMarkdown(wfRes);
  assert.ok(wfMd.includes('Exit Liquidation Waterfall Analysis'));

  const cliCap = JSON.parse(
    execFileSync(process.execPath, [CLI, 'convert', SAFE_SAMPLE, '--format', 'json'], {
      encoding: 'utf8',
    })
  );
  assert.equal(cliCap.converged, true);

  const cliWf = JSON.parse(
    execFileSync(
      process.execPath,
      [CLI, 'waterfall', WATERFALL_SAMPLE, '--exit', '50000000,120000000', '--format', 'json'],
      { encoding: 'utf8' }
    )
  );
  assert.equal(cliWf.scenarios.length, 2);
  assert.equal(cliWf.scenarios[0].exitValuation, 50_000_000);
});
