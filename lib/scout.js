// The Scout brain — deterministic, rule-based analysis of live chain data.
// No external AI key required: every score and sentence below is computed
// from the numbers in the snapshot, and the formula is documented in the
// README so anyone can audit or reproduce it.

// ---------------------------------------------------------------------------
// Health score (0–100) — five components, all from live on-chain data:
//
//   Emission weight  30 pts — the subnet's share of network emission, which
//                    under dTAO follows its EMA price (SubnetMovingPrice).
//                    Log-scaled against the largest subnet's share.
//   Liquidity        25 pts — TAO reserve in the subnet's dTAO pool
//                    (SubnetTAO). Log-scaled against the largest pool.
//   Participation    20 pts — how full the subnet is: registered neurons
//                    (SubnetworkN) vs its own UID capacity (MaxAllowedUids).
//                    Fuller subnets run hotter competition.
//   Validator slots  15 pts — max validators the subnet allows
//                    (MaxAllowedValidators) vs the network max. More slots =
//                    more room for decentralized validation.
//   Maturity         10 pts — age in blocks since registration
//                    (NetworkRegisteredAt) vs the oldest subnet.
//
// Log scaling is used for emission and liquidity because both are heavily
// skewed: a linear scale would crush every small subnet to ~0.
// ---------------------------------------------------------------------------

const WEIGHTS = { emission: 30, liquidity: 25, participation: 20, validators: 15, maturity: 10 };

function logScale(value, max) {
  if (!value || value <= 0 || !max || max <= 0) return 0;
  return Math.min(1, Math.log10(1 + value) / Math.log10(1 + max));
}
function linScale(value, max) {
  if (!value || value <= 0 || !max || max <= 0) return 0;
  return Math.min(1, value / max);
}

export function grade(score) {
  if (score >= 75) return "A";
  if (score >= 60) return "B";
  if (score >= 45) return "C";
  if (score >= 30) return "D";
  return "E";
}

/** Adds `health: { score, grade, parts }` to every subnet, in place. */
export function scoreSubnets(subnets) {
  const maxEmission = Math.max(0, ...subnets.map((s) => s.emissionShare));
  const maxPool = Math.max(0, ...subnets.map((s) => s.poolTao));
  const maxValidators = Math.max(0, ...subnets.map((s) => s.maxValidators));
  const maxAge = Math.max(0, ...subnets.map((s) => s.ageBlocks || 0));

  for (const s of subnets) {
    const fillRatio = s.maxUids > 0 ? s.neurons / s.maxUids : 0;
    const parts = {
      emission: Math.round(WEIGHTS.emission * logScale(s.emissionShare, maxEmission)),
      liquidity: Math.round(WEIGHTS.liquidity * logScale(s.poolTao, maxPool)),
      participation: Math.round(WEIGHTS.participation * Math.min(1, fillRatio)),
      validators: Math.round(WEIGHTS.validators * linScale(s.maxValidators, maxValidators)),
      maturity: Math.round(WEIGHTS.maturity * linScale(s.ageBlocks || 0, maxAge)),
    };
    const score = Object.values(parts).reduce((a, b) => a + b, 0);
    s.health = { score, grade: grade(score), parts };
  }
  return subnets;
}

/** Plain-language explanation of one subnet's health, from its own numbers. */
export function explainSubnet(s) {
  const bits = [];
  if (s.emissionShare >= 5) bits.push(`it captures a large ${s.emissionShare.toFixed(1)}% share of network emission`);
  else if (s.emissionShare >= 1) bits.push(`it holds a meaningful ${s.emissionShare.toFixed(1)}% share of network emission`);
  else if (s.emissionShare > 0) bits.push(`its emission share is small at ${s.emissionShare.toFixed(2)}%`);
  else bits.push("it currently earns no measurable emission share");

  if (s.poolTao >= 100000) bits.push(`its pool is deep with ${fmtTao(s.poolTao)} staked in reserve`);
  else if (s.poolTao >= 10000) bits.push(`its pool holds a solid ${fmtTao(s.poolTao)}`);
  else bits.push(`its pool is thin at ${fmtTao(s.poolTao)}`);

  if (s.neurons >= 200) bits.push(`competition is full with ${s.neurons} neurons registered`);
  else if (s.neurons >= 64) bits.push(`${s.neurons} neurons are registered`);
  else bits.push(`only ${s.neurons} neurons are registered, so competition is light`);

  const ageDays = s.ageBlocks != null ? Math.round((s.ageBlocks * 12) / 86400) : null;
  if (ageDays != null) {
    if (ageDays >= 365) bits.push(`it has been running for about ${Math.floor(ageDays / 30.4)} months`);
    else if (ageDays >= 1) bits.push(`it is about ${ageDays} days old`);
    else bits.push("it registered very recently");
  }
  return `Subnet ${s.netuid} scores ${s.health.score}/100 (grade ${s.health.grade}): ` + bits.join("; ") + ".";
}

/** Network-wide brief: headline stats + a short paragraph summary. */
export function buildBrief(snapshot) {
  const subnets = snapshot.subnets;
  const byEmission = [...subnets].sort((a, b) => b.emissionShare - a.emissionShare);
  const byHealth = [...subnets].sort((a, b) => b.health.score - a.health.score);
  const byPool = [...subnets].sort((a, b) => b.poolTao - a.poolTao);
  const newest = [...subnets].sort((a, b) => (b.registeredAtBlock || 0) - (a.registeredAtBlock || 0))[0];
  const avgHealth = subnets.length
    ? Math.round(subnets.reduce((a, s) => a + s.health.score, 0) / subnets.length)
    : 0;
  const gradeA = subnets.filter((s) => s.health.grade === "A").length;

  const top = byEmission[0];
  const summary =
    `The network has ${snapshot.subnetCount} active subnets at block ${snapshot.block.toLocaleString("en-US")}. ` +
    `Subnet ${top.netuid} leads emission with ${top.emissionShare.toFixed(1)}% of the total, driven by its EMA price. ` +
    `Pools hold ${fmtTao(snapshot.totalPoolTao)} in aggregate TAO reserves, with Subnet ${byPool[0].netuid} the deepest. ` +
    `Average subnet health is ${avgHealth}/100 and ${gradeA} subnets grade A. ` +
    (newest ? `The newest subnet is #${newest.netuid}.` : "");

  return {
    summary,
    stats: {
      block: snapshot.block,
      subnetCount: snapshot.subnetCount,
      totalPoolTao: Math.round(snapshot.totalPoolTao),
      avgHealth,
      gradeACount: gradeA,
      taoPriceUsd: snapshot.taoPrice?.usd ?? null,
      taoChange24h: snapshot.taoPrice?.change24h ?? null,
    },
    leaders: {
      topEmission: pick(byEmission[0]),
      topHealth: pick(byHealth[0]),
      deepestPool: pick(byPool[0]),
      newest: newest ? pick(newest) : null,
    },
  };
}

function pick(s) {
  if (!s) return null;
  return {
    netuid: s.netuid,
    emissionShare: round2(s.emissionShare),
    poolTao: Math.round(s.poolTao),
    healthScore: s.health?.score ?? null,
    healthGrade: s.health?.grade ?? null,
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

export function fmtTao(n) {
  if (n == null) return "—";
  if (n >= 1e6) return "τ " + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "τ " + (n / 1e3).toFixed(1) + "K";
  return "τ " + n.toFixed(0);
}
