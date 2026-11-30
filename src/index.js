/**
 * yc-safe-captable-cli — Zero-dependency Node.js library for:
 * 1. Stacked YC Post-Money SAFE, Pre-Money SAFE & Convertible Note conversions (cap + discount + pro-rata)
 * 2. Iterative Series A Option Pool Shuffle fixed-point solver (exact target post-money unallocated ESOP %)
 * 3. Exit Liquidation Waterfall (1x/2x non-participating & participating preferred + participation caps + seniority)
 */

export function round2(n) {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

export function formatCurrency(value, decimals = 0) {
  if (!Number.isFinite(value)) return '$0';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}$${abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatSharePrice(value) {
  if (!Number.isFinite(value) || value <= 0) return '$0.0000';
  return `$${value.toFixed(4)}`;
}

export function formatPct(value, decimals = 2) {
  if (!Number.isFinite(value)) return '0.00%';
  return `${value.toFixed(decimals)}%`;
}

function getAccruedAmount(inst) {
  const principal = Math.max(0, Number(inst.investment) || 0);
  if (inst.type !== 'convertible_note') return principal;
  const r = Math.max(0, Number(inst.interestRatePct) || 0) / 100;
  const years = Math.max(0, Number(inst.accruedMonths) || 0) / 12;
  if (inst.compounding === 'compound') {
    return principal * Math.pow(1 + r, years);
  }
  return principal * (1 + r * years);
}

function solveCoreCapTable(inputs, poolShuffleOverride) {
  const founders = Array.isArray(inputs.founders) ? inputs.founders : [];
  const instruments = Array.isArray(inputs.instruments) ? inputs.instruments : [];

  const founderShares = founders.reduce((acc, f) => acc + Math.max(0, Number(f.shares) || 0), 0);
  const existingIssued = Math.max(0, Number(inputs.existingIssuedOptions) || 0);
  const existingUnalloc = Math.max(0, Number(inputs.existingUnallocatedPool) || 0);
  const preExistingTotal = Math.max(1, founderShares + existingIssued + existingUnalloc);

  const poolShuffle = poolShuffleOverride ?? (inputs.poolShuffle || 'pre_money');
  if (!['pre_money', 'post_money'].includes(poolShuffle)) {
    throw new Error(`Invalid poolShuffle "${poolShuffle}". Expected "pre_money" or "post_money".`);
  }

  const targetPoolFrac = Math.min(
    0.45,
    Math.max(0, (Number(inputs.targetPostPoolPct) || 0) / 100)
  );
  const pricedEnabled =
    inputs.pricedRoundEnabled !== false && Number(inputs.preMoneyValuation) > 0;
  const preMoneyVal = Math.max(1, Number(inputs.preMoneyValuation) || 0);
  const newInv = pricedEnabled ? Math.max(0, Number(inputs.newInvestment) || 0) : 0;

  if (!pricedEnabled) {
    let postMoneyFractionSum = 0;
    for (const inst of instruments) {
      if (
        (inst.type || 'post_money_safe') === 'post_money_safe' &&
        Number(inst.valuationCap) > 0
      ) {
        postMoneyFractionSum += (Number(inst.investment) || 0) / Number(inst.valuationCap);
      }
    }
    const clampedPostFrac = Math.min(0.92, postMoneyFractionSum);
    const fallbackCap =
      instruments.reduce((m, i) => Math.max(m, Number(i.valuationCap) || 0), 0) || 10_000_000;
    const safeCapShares = preExistingTotal / Math.max(0.08, 1 - clampedPostFrac);
    const refPrice = fallbackCap / safeCapShares;

    const converted = instruments.map((inst, idx) => {
      const type = inst.type || 'post_money_safe';
      const accrued = getAccruedAmount({ ...inst, type });
      const valCap = Number(inst.valuationCap) || 0;
      const discountPct = Number(inst.discountPct) || 0;
      const capPrice =
        valCap > 0
          ? type === 'post_money_safe'
            ? valCap / safeCapShares
            : valCap / preExistingTotal
          : Infinity;
      const discountPrice =
        discountPct > 0 ? refPrice * (1 - Math.min(95, discountPct) / 100) : Infinity;
      const convPrice = Math.min(refPrice, capPrice, discountPrice);
      const method =
        convPrice === capPrice
          ? 'Valuation Cap'
          : convPrice === discountPrice
            ? 'Discount'
            : 'Priced Round';
      const shares = convPrice > 0 && Number.isFinite(convPrice) ? accrued / convPrice : 0;
      return {
        id: inst.id || `safe_${idx + 1}`,
        name: inst.name || `SAFE ${idx + 1}`,
        type,
        principal: round2(Number(inst.investment) || 0),
        accruedAmount: round2(accrued),
        valuationCap: valCap,
        discountPct,
        proRataRight: Boolean(inst.proRataRight),
        conversionPrice: convPrice,
        conversionMethod: method,
        sharesIssued: shares,
        preRoundSafePct: 0,
        postMoneyPct: 0,
        proRataAllocationUsd: 0,
        proRataShares: 0,
        effectiveCapMultiple: 1,
      };
    });

    const totalSafeShares = converted.reduce((s, c) => s + c.sharesIssued, 0);
    const totalPost = preExistingTotal + totalSafeShares;
    for (const c of converted) {
      c.preRoundSafePct = totalPost > 0 ? (c.sharesIssued / totalPost) * 100 : 0;
      c.postMoneyPct = c.preRoundSafePct;
    }

    return {
      sharePrice: refPrice,
      safeCapShares: totalPost,
      poolTopUpShares: 0,
      leadShares: 0,
      totalPostMoneyShares: totalPost,
      converted,
      converged: true,
      iterations: 1,
    };
  }

  let sharePrice = preMoneyVal / preExistingTotal;
  let totalConvertingShares = 0;
  let poolTopUpShares = 0;
  let converged = false;
  let iterations = 0;

  const MAX_ITER = 300;
  const EPS = 1e-10;

  for (let iter = 1; iter <= MAX_ITER; iter += 1) {
    iterations = iter;
    const safeCap = preExistingTotal + totalConvertingShares;
    const preCap = preExistingTotal + (poolShuffle === 'pre_money' ? poolTopUpShares : 0);

    let nextConvertingShares = 0;
    for (const inst of instruments) {
      const type = inst.type || 'post_money_safe';
      const accrued = getAccruedAmount({ ...inst, type });
      if (accrued <= 0) continue;
      const discountPct = Number(inst.discountPct) || 0;
      const valCap = Number(inst.valuationCap) || 0;
      const discountPrice =
        discountPct > 0 ? sharePrice * (1 - Math.min(95, discountPct) / 100) : Infinity;
      let capPrice = Infinity;
      if (valCap > 0) {
        capPrice =
          type === 'post_money_safe'
            ? valCap / Math.max(1, safeCap)
            : valCap / Math.max(1, preCap);
      }
      const convPrice = Math.max(1e-8, Math.min(sharePrice, discountPrice, capPrice));
      nextConvertingShares += accrued / convPrice;
    }

    const maxAllowedSafeShares = preExistingTotal * 20;
    nextConvertingShares = Math.min(maxAllowedSafeShares, nextConvertingShares);

    const preMoneyShares =
      preExistingTotal +
      nextConvertingShares +
      (poolShuffle === 'pre_money' ? poolTopUpShares : 0);
    const nextSharePrice = preMoneyVal / Math.max(1, preMoneyShares);
    const leadShares = newInv / Math.max(1e-8, nextSharePrice);

    const nonPoolPostShares =
      preExistingTotal + nextConvertingShares + leadShares - existingUnalloc;
    const desiredTotalPost = nonPoolPostShares / Math.max(0.05, 1 - targetPoolFrac);
    const desiredTotalUnallocPool = targetPoolFrac * desiredTotalPost;
    const nextPoolTopUp = Math.max(0, desiredTotalUnallocPool - existingUnalloc);

    const priceDelta = Math.abs(nextSharePrice - sharePrice) / Math.max(1e-8, sharePrice);
    const safeDelta =
      Math.abs(nextConvertingShares - totalConvertingShares) /
      Math.max(1, nextConvertingShares + preExistingTotal);
    const poolDelta =
      Math.abs(nextPoolTopUp - poolTopUpShares) /
      Math.max(1, nextPoolTopUp + preExistingTotal);

    const alpha = 0.55;
    sharePrice = sharePrice * (1 - alpha) + nextSharePrice * alpha;
    totalConvertingShares =
      totalConvertingShares * (1 - alpha) + nextConvertingShares * alpha;
    poolTopUpShares = poolTopUpShares * (1 - alpha) + nextPoolTopUp * alpha;

    if (priceDelta < EPS && safeDelta < EPS && poolDelta < EPS) {
      converged = true;
      break;
    }
  }

  const safeCapShares = preExistingTotal + totalConvertingShares;
  const preCapShares =
    preExistingTotal + (poolShuffle === 'pre_money' ? poolTopUpShares : 0);
  const leadShares = newInv / Math.max(1e-8, sharePrice);

  const converted = instruments.map((inst, idx) => {
    const type = inst.type || 'post_money_safe';
    const accrued = getAccruedAmount({ ...inst, type });
    const discountPct = Number(inst.discountPct) || 0;
    const valCap = Number(inst.valuationCap) || 0;
    const discountPrice =
      discountPct > 0 ? sharePrice * (1 - Math.min(95, discountPct) / 100) : Infinity;
    let capPrice = Infinity;
    if (valCap > 0) {
      capPrice =
        type === 'post_money_safe'
          ? valCap / Math.max(1, safeCapShares)
          : valCap / Math.max(1, preCapShares);
    }
    const convPrice = Math.max(1e-8, Math.min(sharePrice, discountPrice, capPrice));
    const method =
      convPrice === capPrice
        ? 'Valuation Cap'
        : convPrice === discountPrice
          ? 'Discount'
          : 'Priced Round';
    const sharesIssued = accrued / convPrice;
    return {
      id: inst.id || `safe_${idx + 1}`,
      name: inst.name || `SAFE ${idx + 1}`,
      type,
      principal: round2(Number(inst.investment) || 0),
      accruedAmount: round2(accrued),
      valuationCap: valCap,
      discountPct,
      proRataRight: Boolean(inst.proRataRight),
      conversionPrice: convPrice,
      conversionMethod: method,
      sharesIssued,
      preRoundSafePct: 0,
      postMoneyPct: 0,
      proRataAllocationUsd: 0,
      proRataShares: 0,
      effectiveCapMultiple: sharePrice / convPrice,
    };
  });

  const exactTotalSafeShares = converted.reduce((s, c) => s + c.sharesIssued, 0);
  const exactSafeCap = preExistingTotal + exactTotalSafeShares;
  const totalPostMoneyShares = exactSafeCap + poolTopUpShares + leadShares;

  for (const c of converted) {
    c.preRoundSafePct = exactSafeCap > 0 ? (c.sharesIssued / exactSafeCap) * 100 : 0;
    c.postMoneyPct =
      totalPostMoneyShares > 0 ? (c.sharesIssued / totalPostMoneyShares) * 100 : 0;
    if (c.proRataRight && newInv > 0) {
      // YC Pro-Rata Side Letter: right to purchase pro-rata share of the priced round based on pre-round ownership
      const allocUsd = newInv * (c.preRoundSafePct / 100);
      c.proRataAllocationUsd = round2(allocUsd);
      c.proRataShares = allocUsd / Math.max(1e-8, sharePrice);
    }
  }

  return {
    sharePrice,
    safeCapShares: exactSafeCap,
    poolTopUpShares,
    leadShares,
    totalPostMoneyShares,
    converted,
    converged,
    iterations,
  };
}

/**
 * Solve a stacked YC Post-Money SAFE + Priced Round + Option Pool Shuffle Cap Table.
 */
export function solveCapTable(inputs) {
  if (!inputs || typeof inputs !== 'object') {
    throw new Error('solveCapTable requires an inputs object.');
  }
  const founders = Array.isArray(inputs.founders) ? inputs.founders : [];
  if (founders.length === 0) {
    throw new Error('founders array must contain at least one founder.');
  }

  const core = solveCoreCapTable(inputs);
  const pricedEnabled =
    inputs.pricedRoundEnabled !== false && Number(inputs.preMoneyValuation) > 0;
  const poolShuffle = inputs.poolShuffle || 'pre_money';
  const noShuffleCore =
    pricedEnabled && poolShuffle === 'pre_money'
      ? solveCoreCapTable(inputs, 'post_money')
      : core;

  const founderShares = founders.reduce((acc, f) => acc + Math.max(0, Number(f.shares) || 0), 0);
  const existingIssued = Math.max(0, Number(inputs.existingIssuedOptions) || 0);
  const existingUnalloc = Math.max(0, Number(inputs.existingUnallocatedPool) || 0);
  const totalExistingShares = founderShares + existingIssued + existingUnalloc;

  const totalUnallocatedPoolShares = existingUnalloc + core.poolTopUpShares;
  const totalSafeShares = core.converted.reduce((s, c) => s + c.sharesIssued, 0);
  const totalSafeInvestment = (inputs.instruments || []).reduce(
    (s, i) => s + Math.max(0, Number(i.investment) || 0),
    0
  );
  const totalSafeAccrued = core.converted.reduce((s, c) => s + c.accruedAmount, 0);
  const totalProRataAllocationUsd = round2(
    core.converted.reduce((s, c) => s + c.proRataAllocationUsd, 0)
  );
  const postMoneyValuation = core.totalPostMoneyShares * core.sharePrice;

  const rows = [];

  for (const f of founders) {
    const shares = Math.max(0, Number(f.shares) || 0);
    rows.push({
      label: `${f.name}${f.role ? ` (${f.role})` : ''}`,
      category: 'Founders',
      shares: Math.round(shares),
      preRoundPct: Number(((shares / totalExistingShares) * 100).toFixed(4)),
      postMoneyPct: Number(((shares / core.totalPostMoneyShares) * 100).toFixed(4)),
      impliedValue: round2(shares * core.sharePrice),
    });
  }

  if (existingIssued > 0) {
    rows.push({
      label: 'Issued Employee Options',
      category: 'ESOP (Issued)',
      shares: Math.round(existingIssued),
      preRoundPct: Number(((existingIssued / totalExistingShares) * 100).toFixed(4)),
      postMoneyPct: Number(((existingIssued / core.totalPostMoneyShares) * 100).toFixed(4)),
      impliedValue: round2(existingIssued * core.sharePrice),
    });
  }

  if (totalUnallocatedPoolShares > 0) {
    rows.push({
      label:
        core.poolTopUpShares > 0
          ? `Unallocated Option Pool (+${Math.round(core.poolTopUpShares).toLocaleString('en-US')} top-up)`
          : 'Unallocated Option Pool',
      category: 'ESOP (Unallocated)',
      shares: Math.round(totalUnallocatedPoolShares),
      preRoundPct: Number(((existingUnalloc / totalExistingShares) * 100).toFixed(4)),
      postMoneyPct: Number(
        ((totalUnallocatedPoolShares / core.totalPostMoneyShares) * 100).toFixed(4)
      ),
      impliedValue: round2(totalUnallocatedPoolShares * core.sharePrice),
    });
  }

  for (const c of core.converted) {
    rows.push({
      label: `${c.name} (${c.conversionMethod})`,
      category: 'SAFEs & Notes',
      shares: Math.round(c.sharesIssued),
      preRoundPct: 0,
      postMoneyPct: Number(c.postMoneyPct.toFixed(4)),
      impliedValue: round2(c.sharesIssued * core.sharePrice),
    });
  }

  if (pricedEnabled && core.leadShares > 0) {
    rows.push({
      label: `${inputs.roundName || 'Series A'} New Investors`,
      category: 'New Investors',
      shares: Math.round(core.leadShares),
      preRoundPct: 0,
      postMoneyPct: Number(((core.leadShares / core.totalPostMoneyShares) * 100).toFixed(4)),
      impliedValue: round2(core.leadShares * core.sharePrice),
    });
  }

  const founderTotalPct = (founderShares / core.totalPostMoneyShares) * 100;
  const founderPctWithoutShuffle =
    (founderShares / noShuffleCore.totalPostMoneyShares) * 100;
  const safeTotalPct = (totalSafeShares / core.totalPostMoneyShares) * 100;
  const unallocatedPoolPct =
    (totalUnallocatedPoolShares / core.totalPostMoneyShares) * 100;
  const esopTotalPct =
    ((existingIssued + totalUnallocatedPoolShares) / core.totalPostMoneyShares) * 100;
  const leadTotalPct = (core.leadShares / core.totalPostMoneyShares) * 100;

  return {
    roundName: inputs.roundName || 'Series A',
    poolShuffle,
    targetPostPoolPct: Number(inputs.targetPostPoolPct) || 0,
    totalExistingShares,
    safeCapShares: Math.round(core.safeCapShares),
    poolTopUpShares: Math.round(core.poolTopUpShares),
    totalUnallocatedPoolShares: Math.round(totalUnallocatedPoolShares),
    leadShares: Math.round(core.leadShares),
    totalPostMoneyShares: Math.round(core.totalPostMoneyShares),
    sharePrice: Number(core.sharePrice.toFixed(6)),
    postMoneyValuation: round2(postMoneyValuation),
    totalSafeInvestment: round2(totalSafeInvestment),
    totalSafeAccrued: round2(totalSafeAccrued),
    totalSafeShares: Math.round(totalSafeShares),
    totalProRataAllocationUsd,
    convertedInstruments: core.converted.map((c) => ({
      ...c,
      conversionPrice: Number(c.conversionPrice.toFixed(6)),
      sharesIssued: Math.round(c.sharesIssued),
      preRoundSafePct: Number(c.preRoundSafePct.toFixed(4)),
      postMoneyPct: Number(c.postMoneyPct.toFixed(4)),
      proRataShares: Math.round(c.proRataShares),
      effectiveCapMultiple: Number(c.effectiveCapMultiple.toFixed(4)),
    })),
    rows,
    founderTotalPct: Number(founderTotalPct.toFixed(4)),
    founderPctWithoutShuffle: Number(founderPctWithoutShuffle.toFixed(4)),
    shuffleDilutionPct: Number(
      Math.max(0, founderPctWithoutShuffle - founderTotalPct).toFixed(4)
    ),
    safeTotalPct: Number(safeTotalPct.toFixed(4)),
    unallocatedPoolPct: Number(unallocatedPoolPct.toFixed(4)),
    esopTotalPct: Number(esopTotalPct.toFixed(4)),
    leadTotalPct: Number(leadTotalPct.toFixed(4)),
    converged: core.converged,
    iterations: core.iterations,
  };
}

/**
 * Exit Liquidation Waterfall Engine:
 * Supports 1x/2x+ Non-Participating Preferred, Participating Preferred (uncapped or capped e.g. 3x),
 * Seniority ranks (1 = highest, equal ranks = pari passu), and exact equilibrium conversion-to-common.
 */
export function evaluateWaterfallAtExit(exitValuation, rawTranches, commonLabel = 'Founders & Common') {
  const V = Math.max(0, Number(exitValuation) || 0);
  const tranches = (Array.isArray(rawTranches) ? rawTranches : []).map((t, idx) => ({
    id: t.id || `tranche_${idx + 1}`,
    name: t.name || `Preferred ${idx + 1}`,
    seniority: Math.max(1, Number(t.seniority) || 1),
    invested: Math.max(0, Number(t.invested) || 0),
    ownershipPct: Math.max(0, Number(t.ownershipPct) || 0),
    multiple: Math.max(0, Number(t.multiple ?? 1)),
    participating: Boolean(t.participating),
    participationCapMultiple:
      t.participationCapMultiple !== undefined && t.participationCapMultiple !== null
        ? Math.max(0, Number(t.participationCapMultiple))
        : null,
  }));

  const sumPrefPct = tranches.reduce((s, t) => s + t.ownershipPct, 0);
  if (sumPrefPct > 100.001) {
    throw new Error(`Preferred ownership percentages sum to ${sumPrefPct.toFixed(2)}% (> 100%).`);
  }
  const commonPct = Math.max(0, 100 - sumPrefPct);

  const runDistribution = (convSet) => {
    const payouts = {};
    const prefPaid = {};
    const outcomes = {};

    for (const t of tranches) {
      payouts[t.id] = 0;
      prefPaid[t.id] = 0;
      outcomes[t.id] = convSet.has(t.id)
        ? 'Converted to Common'
        : t.participating
          ? t.participationCapMultiple
            ? `Participating (${t.multiple}x, ${t.participationCapMultiple}x Cap)`
            : `Participating (${t.multiple}x, Uncapped)`
          : `Liquidation Preference (${t.multiple}x)`;
    }

    let remaining = V;

    // Step 1: Pay liquidation preferences in seniority order (1 = highest; equal = pari passu)
    const activePref = tranches.filter((t) => !convSet.has(t.id));
    const ranks = Array.from(new Set(activePref.map((t) => t.seniority))).sort((a, b) => a - b);

    for (const rank of ranks) {
      if (remaining <= 1e-9) break;
      const group = activePref.filter((t) => t.seniority === rank);
      const claims = group.map((t) => ({
        tranche: t,
        claim: t.invested * t.multiple,
      }));
      const totalClaim = claims.reduce((s, c) => s + c.claim, 0);
      if (totalClaim <= 0) continue;

      if (remaining >= totalClaim) {
        for (const c of claims) {
          payouts[c.tranche.id] += c.claim;
          prefPaid[c.tranche.id] += c.claim;
        }
        remaining -= totalClaim;
      } else {
        for (const c of claims) {
          const slice = remaining * (c.claim / totalClaim);
          payouts[c.tranche.id] += slice;
          prefPaid[c.tranche.id] += slice;
        }
        remaining = 0;
      }
    }

    // Step 2: Water-fill remaining proceeds among Common + Converted Preferred + Participating Preferred
    let commonPayout = 0;
    if (remaining > 1e-9) {
      const participants = [];
      if (commonPct > 0) {
        participants.push({
          id: '__common__',
          isCommon: true,
          pct: commonPct,
          capRemaining: Infinity,
        });
      }

      for (const t of tranches) {
        if (convSet.has(t.id)) {
          if (t.ownershipPct > 0) {
            participants.push({
              id: t.id,
              isCommon: false,
              pct: t.ownershipPct,
              capRemaining: Infinity,
            });
          }
        } else if (t.participating && t.ownershipPct > 0) {
          const totalCapUsd =
            t.participationCapMultiple !== null && t.participationCapMultiple > 0
              ? t.invested * t.participationCapMultiple
              : Infinity;
          const capRemaining = Math.max(0, totalCapUsd - payouts[t.id]);
          if (capRemaining > 1e-9) {
            participants.push({
              id: t.id,
              isCommon: false,
              pct: t.ownershipPct,
              capRemaining,
            });
          }
        }
      }

      let active = participants.filter((p) => p.pct > 0 && p.capRemaining > 1e-9);
      let guard = 0;
      while (remaining > 1e-6 && active.length > 0 && guard < 50) {
        guard += 1;
        const weightSum = active.reduce((s, p) => s + p.pct, 0);
        if (weightSum <= 0) break;

        let anyHitCap = false;
        let distributedThisPass = 0;

        for (const p of active) {
          const proRata = remaining * (p.pct / weightSum);
          if (proRata >= p.capRemaining - 1e-9) {
            const take = p.capRemaining;
            if (p.isCommon) commonPayout += take;
            else payouts[p.id] += take;
            distributedThisPass += take;
            p.capRemaining = 0;
            anyHitCap = true;
          }
        }

        if (anyHitCap) {
          remaining = Math.max(0, remaining - distributedThisPass);
          active = active.filter((p) => p.capRemaining > 1e-9);
        } else {
          for (const p of active) {
            const proRata = remaining * (p.pct / weightSum);
            if (p.isCommon) commonPayout += proRata;
            else payouts[p.id] += proRata;
          }
          remaining = 0;
        }
      }
    }

    return { payouts, outcomes, commonPayout };
  };

  // Iterative best-response equilibrium for rational conversion to common
  const convSet = new Set();
  const maxPasses = Math.max(4, tranches.length * 4);
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let changed = false;
    const current = runDistribution(convSet);

    for (const t of tranches) {
      const altSet = new Set(convSet);
      if (altSet.has(t.id)) altSet.delete(t.id);
      else altSet.add(t.id);

      const alt = runDistribution(altSet);
      if (alt.payouts[t.id] > current.payouts[t.id] + 1e-4) {
        if (convSet.has(t.id)) convSet.delete(t.id);
        else convSet.add(t.id);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const final = runDistribution(convSet);
  const stakeholders = tranches.map((t) => {
    const payout = final.payouts[t.id] || 0;
    return {
      id: t.id,
      name: t.name,
      role: 'Preferred',
      seniority: t.seniority,
      invested: round2(t.invested),
      ownershipPct: t.ownershipPct,
      convertedToCommon: convSet.has(t.id),
      outcome: final.outcomes[t.id],
      payout: round2(payout),
      pctOfProceeds: V > 0 ? Number(((payout / V) * 100).toFixed(4)) : 0,
      moic: t.invested > 0 ? Number((payout / t.invested).toFixed(4)) : 0,
    };
  });

  stakeholders.push({
    id: '__common__',
    name: commonLabel,
    role: 'Common',
    seniority: null,
    invested: 0,
    ownershipPct: Number(commonPct.toFixed(4)),
    convertedToCommon: false,
    outcome: 'Residual Common Equity',
    payout: round2(final.commonPayout),
    pctOfProceeds: V > 0 ? Number(((final.commonPayout / V) * 100).toFixed(4)) : 0,
    moic: null,
  });

  const totalDistributed = round2(stakeholders.reduce((s, x) => s + x.payout, 0));

  return {
    exitValuation: round2(V),
    totalDistributed,
    commonPayout: round2(final.commonPayout),
    preferredPayout: round2(V - final.commonPayout),
    stakeholders,
  };
}

export function computeLiquidationWaterfall(inputs) {
  if (!inputs || typeof inputs !== 'object') {
    throw new Error('computeLiquidationWaterfall requires an inputs object.');
  }
  const tranches = Array.isArray(inputs.tranches) ? inputs.tranches : [];
  const commonLabel = inputs.commonLabel || 'Founders & Common';
  const exitValuations = Array.isArray(inputs.exitValuations) && inputs.exitValuations.length > 0
    ? inputs.exitValuations.map((v) => Math.max(0, Number(v) || 0))
    : [Math.max(0, Number(inputs.exitValuation) || 50_000_000)];

  const scenarios = exitValuations.map((ev) =>
    evaluateWaterfallAtExit(ev, tranches, commonLabel)
  );

  return {
    commonLabel,
    trancheCount: tranches.length,
    scenarios,
  };
}

export function formatCapTableMarkdown(res) {
  const lines = [
    `# Startup Cap Table — ${res.roundName} (${res.poolShuffle === 'pre_money' ? 'Pre-Money Option Pool Shuffle' : 'Post-Money Pool'})`,
    '',
    `- **Share Price:** ${formatSharePrice(res.sharePrice)} | **Post-Money Valuation:** ${formatCurrency(res.postMoneyValuation)} | **Post-Money Shares:** ${res.totalPostMoneyShares.toLocaleString('en-US')}`,
    `- **Unallocated ESOP Pool:** ${formatPct(res.unallocatedPoolPct)} (Target: ${formatPct(res.targetPostPoolPct)} | Top-Up: +${res.poolTopUpShares.toLocaleString('en-US')} shares) | **Solver Converged:** ${res.converged ? `Yes (${res.iterations} iter)` : 'No'}`,
    `- **Founder Ownership:** **${formatPct(res.founderTotalPct)}** (vs. ${formatPct(res.founderPctWithoutShuffle)} without pre-money shuffle → **-${formatPct(res.shuffleDilutionPct)}** shuffle impact)`,
    '',
    '## Ownership Summary',
    '',
    '| Stakeholder | Category | Shares | Pre-Round % | Post-Money % | Implied Value |',
    '| :--- | :--- | ---: | ---: | ---: | ---: |',
  ];

  for (const r of res.rows) {
    lines.push(
      `| ${r.label} | ${r.category} | ${r.shares.toLocaleString('en-US')} | ${formatPct(r.preRoundPct)} | **${formatPct(r.postMoneyPct)}** | ${formatCurrency(r.impliedValue)} |`
    );
  }

  if (res.convertedInstruments.length > 0) {
    lines.push(
      '',
      '## Converting SAFEs & Notes',
      '',
      '| Instrument | Type | Accrued | Method | Conv. Price | Shares Issued | Pre-Round SAFE % | Post-Money % | Pro-Rata Allocation |',
      '| :--- | :--- | ---: | :--- | ---: | ---: | ---: | ---: | ---: |'
    );
    for (const c of res.convertedInstruments) {
      lines.push(
        `| ${c.name} | ${c.type} | ${formatCurrency(c.accruedAmount)} | ${c.conversionMethod} | ${formatSharePrice(c.conversionPrice)} | ${c.sharesIssued.toLocaleString('en-US')} | ${formatPct(c.preRoundSafePct)} | ${formatPct(c.postMoneyPct)} | ${c.proRataRight ? formatCurrency(c.proRataAllocationUsd) : '—'} |`
      );
    }
  }

  return lines.join('\n');
}

export function formatWaterfallMarkdown(res) {
  const lines = ['# Exit Liquidation Waterfall Analysis', ''];

  for (const sc of res.scenarios) {
    lines.push(
      `## Exit Valuation: ${formatCurrency(sc.exitValuation)}`,
      '',
      `- **Preferred Payout:** ${formatCurrency(sc.preferredPayout)} | **${res.commonLabel} Payout:** **${formatCurrency(sc.commonPayout)}**`,
      '',
      '| Stakeholder | Role | Ownership % | Outcome | Payout | % of Proceeds | MOIC |',
      '| :--- | :--- | ---: | :--- | ---: | ---: | ---: |'
    );
    for (const s of sc.stakeholders) {
      lines.push(
        `| ${s.name} | ${s.role} | ${formatPct(s.ownershipPct)} | ${s.outcome} | **${formatCurrency(s.payout)}** | ${formatPct(s.pctOfProceeds)} | ${s.moic !== null ? `${s.moic.toFixed(2)}x` : '—'} |`
      );
    }
    lines.push('');
  }

  return lines.join('\n');
}
