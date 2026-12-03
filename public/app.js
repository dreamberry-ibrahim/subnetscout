// SubnetScout frontend — vanilla JS, no build step.
const $ = (id) => document.getElementById(id);
const fmtInt = (n) => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));
const fmtTao = (n) => {
  if (n == null) return "—";
  if (n >= 1e6) return "τ " + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "τ " + (n / 1e3).toFixed(1) + "K";
  return "τ " + n.toFixed(0);
};
const fmtAge = (blocks) => {
  if (blocks == null) return "—";
  const days = (blocks * 12) / 86400;
  if (days >= 365) return (days / 30.4).toFixed(1) + " mo";
  if (days >= 1) return Math.round(days) + " d";
  return Math.max(1, Math.round(blocks * 12 / 3600)) + " h";
};

let subnets = [];

async function loadBrief() {
  const r = await fetch("/api/brief");
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || "brief failed");
  $("briefText").textContent = j.summary;
  const s = j.stats;
  $("statBlock").textContent = fmtInt(s.block);
  $("statSubnets").textContent = s.subnetCount;
  $("statPools").textContent = fmtTao(s.totalPoolTao);
  if (s.taoPriceUsd != null) {
    const chg = s.taoChange24h;
    $("statPrice").innerHTML =
      "$" + s.taoPriceUsd.toFixed(2) +
      (chg != null ? ` <span class="${chg >= 0 ? "up" : "down"}">${chg >= 0 ? "▲" : "▼"} ${Math.abs(chg).toFixed(1)}%</span>` : "");
  }
  $("briefMeta").innerHTML =
    `Average health ${s.avgHealth}/100 · ${s.gradeACount} subnets grade A · ` +
    `updated ${new Date(j.fetchedAt).toLocaleTimeString()}` +
    (j.stale ? ` · <span class="stale">showing cached snapshot</span>` : "");

  const L = j.leaders;
  const cards = [
    ["Top emission", L.topEmission, (x) => `${x.emissionShare}% of emission`],
    ["Top health", L.topHealth, (x) => `score ${x.healthScore}/100`],
    ["Deepest pool", L.deepestPool, (x) => fmtTao(x.poolTao) + " reserve"],
    ["Newest subnet", L.newest, () => "latest registration"],
  ];
  $("leaders").innerHTML = "";
  for (const [label, x, sub] of cards) {
    if (!x) continue;
    const b = document.createElement("button");
    b.className = "leader";
    b.innerHTML = `<span class="leader-label">${label}</span>
      <span class="leader-name">Subnet ${x.netuid}</span>
      <span class="leader-sub">${sub(x)}</span>`;
    b.addEventListener("click", () => showDetail(x.netuid));
    $("leaders").appendChild(b);
  }
}

async function loadSubnets() {
  const sort = $("sortSelect").value;
  const r = await fetch(`/api/subnets?sort=${encodeURIComponent(sort)}`);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || "subnets failed");
  subnets = j.subnets;
  renderRows();
  $("tableMeta").innerHTML =
    `Block ${fmtInt(j.block)} · data: ${j.source} · updated ${new Date(j.fetchedAt).toLocaleTimeString()}` +
    (j.stale ? ` · <span class="stale">cached snapshot</span>` : "");
}

function renderRows() {
  const q = $("searchBox").value.trim();
  const rows = subnets.filter((s) => !q || String(s.netuid).includes(q));
  const tb = $("subnetRows");
  tb.innerHTML = "";
  rows.forEach((s, i) => {
    const tr = document.createElement("tr");
    tr.innerHTML =
      `<td>${i + 1}</td>` +
      `<td><strong>Subnet ${s.netuid}</strong></td>` +
      `<td><span class="grade grade-${s.health.grade}">${s.health.grade}</span>${s.health.score}</td>` +
      `<td>${s.emissionShare.toFixed(2)}%</td>` +
      `<td>${s.emaPriceTao != null ? s.emaPriceTao.toFixed(4) : "—"}</td>` +
      `<td>${fmtTao(s.poolTao)}</td>` +
      `<td>${fmtInt(s.neurons)}</td>` +
      `<td>${fmtInt(s.maxValidators)}</td>` +
      `<td>${s.tempo ?? "—"}</td>` +
      `<td>${fmtAge(s.ageBlocks)}</td>`;
    tr.addEventListener("click", () => showDetail(s.netuid));
    tb.appendChild(tr);
  });
  if (!rows.length) {
    tb.innerHTML = `<tr><td colspan="10" class="loading">No subnets match.</td></tr>`;
  }
}

const PART_LABELS = {
  emission: ["Emission", 30],
  liquidity: ["Liquidity", 25],
  participation: ["Participation", 20],
  validators: ["Validator slots", 15],
  maturity: ["Maturity", 10],
};

async function showDetail(netuid) {
  const r = await fetch(`/api/subnet/${netuid}`);
  const j = await r.json();
  if (!r.ok) return;
  const s = j.subnet;
  $("detailCard").hidden = false;
  $("detailTitle").innerHTML =
    `Subnet ${s.netuid} <span class="grade grade-${s.health.grade}">${s.health.grade}</span> ${s.health.score}/100`;
  $("detailExplain").textContent = j.explain;
  const cells = [
    ["Emission share", s.emissionShare.toFixed(2) + "%"],
    ["EMA price", s.emaPriceTao != null ? "τ " + s.emaPriceTao.toFixed(4) : "—"],
    ["Spot price", s.priceTao != null ? "τ " + s.priceTao.toFixed(4) : "—"],
    ["Pool reserve", fmtTao(s.poolTao)],
    ["Alpha in pool", fmtTao(s.alphaIn)],
    ["Alpha outstanding", fmtTao(s.alphaOutstanding)],
    ["Neurons", fmtInt(s.neurons)],
    ["UID capacity", s.maxUids ? `${fmtInt(s.neurons)} / ${fmtInt(s.maxUids)}` : "—"],
    ["Max validators", fmtInt(s.maxValidators)],
    ["Tempo", s.tempo ?? "—"],
    ["Registered at block", fmtInt(s.registeredAtBlock)],
    ["Age", fmtAge(s.ageBlocks)],
  ];
  $("detailGrid").innerHTML = cells
    .map(([k, v]) => `<div class="detail-cell"><span class="k">${k}</span><span class="v">${v}</span></div>`)
    .join("");
  $("detailBars").innerHTML = Object.entries(PART_LABELS)
    .map(([key, [label, max]]) => {
      const val = s.health.parts[key];
      const pct = Math.round((val / max) * 100);
      return `<div class="bar-row"><span>${label}</span>
        <span class="bar-track"><span class="bar-fill" style="display:block;width:${pct}%"></span></span>
        <span>${val} / ${max}</span></div>`;
    })
    .join("");
  $("detailCard").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("sortSelect").addEventListener("change", loadSubnets);
$("searchBox").addEventListener("input", renderRows);
$("detailClose").addEventListener("click", () => { $("detailCard").hidden = true; });

(async () => {
  try {
    await Promise.all([loadBrief(), loadSubnets()]);
  } catch (err) {
    $("briefText").textContent = "Could not load live chain data: " + err.message;
  }
})();
