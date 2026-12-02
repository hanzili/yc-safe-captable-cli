# yc-safe-captable-cli

A zero-dependency Node.js CLI & ESM library (`yc-safe`) for startup founders, CFOs, and venture analysts to model **Stacked YC Post-Money SAFE Conversions** (valuation cap, discount, convertible note interest & pro-rata rights), an **Iterative Series A Option Pool Shuffle Solver** (converging exact target post-money unallocated ESOP %), and **Exit Liquidation Waterfalls** (1x/2x non-participating & participating preferred with participation caps, seniority tiers, and game-theoretic conversion equilibrium).

> **Try it Free in Your Browser (100% Local, Zero Upload):** Model stacked YC Post-Money SAFEs, Series A option pool shuffle dilution, exit liquidation waterfalls, 83(b)/QSBS tax, and board-ready PDF/Excel exports with **zero cap table data uploaded** — a zero-subscription alternative to Carta & Pulley. Launch **[CapSheet (`https://capsheet.hanzilla.co`)](https://capsheet.hanzilla.co)** · [CapSheet vs Carta](https://capsheet.hanzilla.co/vs/carta)

> **Need Excel/PDF workpapers for your team?** This CLI is **100% free & MIT-licensed forever**.
> For teammates wanting browser-local Excel/PDF exports (0 bytes uploaded): **[CapSheet Free Demo](https://capsheet.hanzilla.co)** · **[Free 7-Day Firm Trial (No Card)](https://capsheet.hanzilla.co/?trial=1)** · **[One-Time Pack ($29, 25 exports, No Subscription)](https://buy.stripe.com/3cIcN7b2hgiV16QfcTgQE0c)** · **[Firm Annual Unlimited ($279/yr, Stripe PDF Invoice)](https://buy.stripe.com/bJe4gB9Yd0jX8zi1m3gQE0d)** · Use code **`FIRM20`** at checkout for **20% off**.

## What It Models

- **Stacked YC Post-Money SAFEs & Convertible Notes (`convert`):**
  - Implements official YC Post-Money SAFE `Company Capitalization` (includes existing shares + existing pool + **all converting SAFEs/Notes**, excluding new Series A shares & new pool top-up), plus Pre-Money SAFEs and Convertible Notes (simple or compound interest).
  - Selects `min(roundPrice, capPrice, discountPrice)` per instrument and computes YC Pro-Rata Side Letter allocation dollars & shares.
- **Iterative Series A Option Pool Shuffle Solver (`convert`):**
  - Coupled fixed-point solver that converges simultaneously on SAFE conversion prices, priced-round share price, and the exact new ESOP pool top-up required so that post-money unallocated options equal `targetPostPoolPct` to `< 0.001%`.
  - Automatically runs a side-by-side counterfactual comparing **Pre-Money Shuffle vs. Post-Money Pool Expansion** to quantify exact founder shuffle dilution (`shuffleDilutionPct`).
- **Exit Liquidation Waterfall (`waterfall`):**
  - Models seniority tiers (1 = most senior; equal ranks = *pari passu* pro-rata), `1x`/`2x`+ non-participating preferred, and uncapped or capped participating preferred (e.g., `1x` participating with `3x` cap) using water-filling and rational Nash-equilibrium conversion-to-common.

## Quick Usage

```bash
# 1. Solve stacked YC Post-Money SAFEs + Series A 10% Pre-Money Option Pool Shuffle
node bin/cli.js convert samples/series_a_stacked_safes.json

# JSON output for cap table pipelines / financial models
node bin/cli.js convert samples/series_a_stacked_safes.json --format json

# 2. Run Exit Liquidation Waterfall across multiple exit scenarios
node bin/cli.js waterfall samples/exit_waterfall.json

# Override exit valuations directly from CLI
node bin/cli.js waterfall samples/exit_waterfall.json --exit 35000000,80000000,200000000
```

### Library Usage (ESM)

```js
import { solveCapTable, evaluateWaterfallAtExit } from 'yc-safe-captable-cli';

const payout = evaluateWaterfallAtExit(65_000_000, [
  {
    name: 'Series A (1x Part, 3x Cap)',
    seniority: 1,
    invested: 5_000_000,
    ownershipPct: 20,
    multiple: 1,
    participating: true,
    participationCapMultiple: 3,
  },
]);
console.log(payout.stakeholders);
```

## Running Tests

```bash
npm test
```

## License

MIT — see [LICENSE](LICENSE).
