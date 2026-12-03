// Bittensor chain data layer.
//
// Data source: the Bittensor chain itself, read through the official public
// entrypoint (wss://entrypoint-finney.opentensor.ai:443) over WebSocket
// JSON-RPC. No API key, no account, no wallet — read-only state queries.
//
// How it works:
//  - Storage keys for SubtensorModule maps are computed locally with a
//    pure-JS xxhash64 (twox128 pallet/item prefixes). For the maps we read,
//    the raw u16 netuid is the last 2 bytes of every key (Identity /
//    *Concat hashers), so a map is listed with state_getKeysPaged and its
//    values fetched in bulk with state_queryStorageAt.
//  - Values are SCALE-decoded by hand (u16 / u64 / fixed-point) — the app
//    stays zero-dependency.
//
// Snapshots are cached in memory; on upstream errors the last good snapshot
// is served and flagged stale instead of failing.

const RPC_URL = process.env.BITTENSOR_RPC_URL || "wss://entrypoint-finney.opentensor.ai:443";
const CACHE_TTL_MS = 120_000;
const REQUEST_TIMEOUT_MS = 25_000;
const RAO = 1e9; // 1 TAO = 1e9 rao

// ---------------------------------------------------------------------------
// xxhash64 / twox128 (pure JS, BigInt) — verified against known vectors:
//   xxh64("") seed 0        = ef46db3751d8e999
//   twox128("System")       = 26aa394eea5630e07c48ae0c9558cef7
// ---------------------------------------------------------------------------
const P1 = 11400714785074694791n, P2 = 14029467366897019727n, P3 = 1609587929392839161n,
      P4 = 9650029242287828579n, P5 = 2870177450012600261n;
const MASK64 = (1n << 64n) - 1n;
const rotl64 = (x, r) => ((x << r) | (x >> (64n - r))) & MASK64;

export function xxh64(input, seed = 0n) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const len = buf.length;
  let p = 0, h;
  const r64 = (o) => buf.readBigUInt64LE(o);
  const r32 = (o) => BigInt(buf.readUInt32LE(o));
  if (len >= 32) {
    let v1 = (seed + P1 + P2) & MASK64, v2 = (seed + P2) & MASK64,
        v3 = seed & MASK64, v4 = (seed - P1) & MASK64;
    const limit = len - 32;
    while (p <= limit) {
      v1 = (rotl64((v1 + r64(p) * P2) & MASK64, 31n) * P1) & MASK64; p += 8;
      v2 = (rotl64((v2 + r64(p) * P2) & MASK64, 31n) * P1) & MASK64; p += 8;
      v3 = (rotl64((v3 + r64(p) * P2) & MASK64, 31n) * P1) & MASK64; p += 8;
      v4 = (rotl64((v4 + r64(p) * P2) & MASK64, 31n) * P1) & MASK64; p += 8;
    }
    h = (rotl64(v1, 1n) + rotl64(v2, 7n) + rotl64(v3, 12n) + rotl64(v4, 18n)) & MASK64;
    for (const v0 of [v1, v2, v3, v4]) {
      const v = (rotl64((v0 * P2) & MASK64, 31n) * P1) & MASK64;
      h ^= v; h = (h * P1 + P4) & MASK64;
    }
  } else {
    h = (seed + P5) & MASK64;
  }
  h = (h + BigInt(len)) & MASK64;
  while (p + 8 <= len) {
    const k = (rotl64((r64(p) * P2) & MASK64, 31n) * P1) & MASK64;
    h ^= k; h = (rotl64(h, 27n) * P1 + P4) & MASK64; p += 8;
  }
  if (p + 4 <= len) {
    h ^= (r32(p) * P1) & MASK64; h = (rotl64(h, 23n) * P2 + P3) & MASK64; p += 4;
  }
  while (p < len) {
    h ^= (BigInt(buf[p]) * P5) & MASK64; h = (rotl64(h, 11n) * P1) & MASK64; p += 1;
  }
  h ^= h >> 33n; h = (h * P2) & MASK64; h ^= h >> 29n; h = (h * P3) & MASK64; h ^= h >> 32n;
  return h & MASK64;
}

export function twox128(str) {
  const b = Buffer.from(str, "utf8");
  const out = Buffer.alloc(16);
  out.writeBigUInt64LE(xxh64(b, 0n), 0);
  out.writeBigUInt64LE(xxh64(b, 1n), 8);
  return out.toString("hex");
}

const PALLET_PREFIX = twox128("SubtensorModule");
const itemPrefix = (item) => "0x" + PALLET_PREFIX + twox128(item);

// ---------------------------------------------------------------------------
// Minimal WebSocket JSON-RPC client (global WebSocket, Node >= 22).
// One shared connection, auto-reconnect, per-request timeouts.
// ---------------------------------------------------------------------------
let ws = null;
let wsReady = null;
let nextId = 0;
const pending = new Map();

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return wsReady;
  }
  ws = new WebSocket(RPC_URL);
  wsReady = new Promise((resolve, reject) => {
    const onErr = (e) => reject(new Error("Bittensor RPC connection failed: " + (e.message || e.type || "error")));
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", onErr, { once: true });
  });
  ws.addEventListener("message", (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    const slot = pending.get(msg.id);
    if (!slot) return;
    pending.delete(msg.id);
    clearTimeout(slot.timer);
    if (msg.error) slot.reject(new Error(`RPC ${msg.error.code}: ${msg.error.message}`));
    else slot.resolve(msg.result);
  });
  ws.addEventListener("close", () => {
    for (const slot of pending.values()) {
      clearTimeout(slot.timer);
      slot.reject(new Error("Bittensor RPC connection closed"));
    }
    pending.clear();
    ws = null; wsReady = null;
  });
  return wsReady;
}

async function rpc(method, params = []) {
  const sock = await connect();
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`RPC timeout: ${method}`));
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    sock.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  });
}

// ---------------------------------------------------------------------------
// SCALE decoders (little-endian)
// ---------------------------------------------------------------------------
const hexBuf = (hex) => Buffer.from(hex.startsWith("0x") ? hex.slice(2) : hex, "hex");
const decU16 = (hex) => hexBuf(hex).readUInt16LE(0);
const decU64 = (hex) => Number(hexBuf(hex).readBigUInt64LE(0));
// SubnetMovingPrice: 128-bit fixed point, value = raw / 2^32 (verified
// against live pool spot prices during development).
const decMovingPrice = (hex) => {
  const b = hexBuf(hex);
  const lo = b.readBigUInt64LE(0);
  const hi = b.length >= 16 ? b.readBigUInt64LE(8) : 0n;
  return Number(lo + (hi << 64n)) / 2 ** 32;
};

// Fetch one SubtensorModule map as Map<netuid, decodedValue>.
async function fetchMap(item, decode) {
  const keys = await rpc("state_getKeysPaged", [itemPrefix(item), 1000, null, null]);
  const out = new Map();
  for (let i = 0; i < keys.length; i += 250) {
    const chunk = keys.slice(i, i + 250);
    const result = await rpc("state_queryStorageAt", [chunk, null]);
    for (const [keyHex, valHex] of result[0].changes) {
      if (valHex == null) continue;
      const kb = hexBuf(keyHex);
      const netuid = kb.readUInt16LE(kb.length - 2);
      out.set(netuid, decode(valHex));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// TAO/USD price — CoinGecko free public API (no key). Fail-soft.
// ---------------------------------------------------------------------------
let priceCache = { at: 0, data: null };
async function getTaoPrice() {
  const now = Date.now();
  if (priceCache.data && now - priceCache.at < CACHE_TTL_MS) return priceCache.data;
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=bittensor&vs_currencies=usd&include_24hr_change=true",
      { headers: { accept: "application/json" } }
    );
    if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
    const j = await res.json();
    const data = { usd: j.bittensor?.usd ?? null, change24h: j.bittensor?.usd_24h_change ?? null };
    priceCache = { at: now, data };
    return data;
  } catch {
    return priceCache.data || { usd: null, change24h: null };
  }
}

// ---------------------------------------------------------------------------
// Network snapshot
// ---------------------------------------------------------------------------
let snapshot = null; // { at, data }
let refreshInFlight = null;

async function fetchSnapshot() {
  const [header, networks, tempo, neurons, taoPool, alphaIn, alphaOut, registeredAt, maxValidatorsMap, maxUidsMap, movingPrice, taoPrice] =
    await Promise.all([
      rpc("chain_getHeader"),
      fetchMap("NetworksAdded", (v) => hexBuf(v)[0] === 1),
      fetchMap("Tempo", decU16),
      fetchMap("SubnetworkN", decU16),
      fetchMap("SubnetTAO", decU64),
      fetchMap("SubnetAlphaIn", decU64),
      fetchMap("SubnetAlphaOut", decU64),
      fetchMap("NetworkRegisteredAt", decU64),
      fetchMap("MaxAllowedValidators", decU16),
      fetchMap("MaxAllowedUids", decU16),
      fetchMap("SubnetMovingPrice", decMovingPrice),
      getTaoPrice(),
    ]);

  const block = parseInt(header.number, 16);
  const totalMoving = [...movingPrice.values()].reduce((a, b) => a + b, 0);

  const subnets = [...networks.keys()]
    .filter((n) => networks.get(n))
    .sort((a, b) => a - b)
    .map((netuid) => {
      const poolTaoRao = taoPool.get(netuid) ?? 0;
      const alphaInRao = alphaIn.get(netuid) ?? 0;
      const price = alphaInRao > 0 ? poolTaoRao / alphaInRao : null; // TAO per alpha
      const ema = movingPrice.get(netuid) ?? 0;
      const regBlock = registeredAt.get(netuid) ?? null;
      return {
        netuid,
        tempo: tempo.get(netuid) ?? null,
        neurons: neurons.get(netuid) ?? 0,
        maxValidators: maxValidatorsMap.get(netuid) ?? 0,
        maxUids: maxUidsMap.get(netuid) ?? 0,
        poolTao: poolTaoRao / RAO,
        alphaIn: alphaInRao / RAO,
        alphaOutstanding: (alphaOut.get(netuid) ?? 0) / RAO,
        priceTao: price,
        emaPriceTao: ema > 0 ? ema : null,
        emissionShare: totalMoving > 0 ? (ema / totalMoving) * 100 : 0,
        registeredAtBlock: regBlock,
        ageBlocks: regBlock != null ? Math.max(0, block - regBlock) : null,
      };
    });

  return {
    block,
    taoPrice,
    subnetCount: subnets.length,
    totalPoolTao: subnets.reduce((a, s) => a + s.poolTao, 0),
    subnets,
  };
}

/**
 * Returns { data, fetchedAt, stale } — serves the cached snapshot inside the
 * TTL, refreshes otherwise, and falls back to the last good snapshot on error.
 */
export async function getNetworkSnapshot() {
  const now = Date.now();
  if (snapshot && now - snapshot.at < CACHE_TTL_MS) {
    return { data: snapshot.data, fetchedAt: snapshot.at, stale: false };
  }
  if (!refreshInFlight) {
    refreshInFlight = fetchSnapshot()
      .then((data) => {
        snapshot = { at: Date.now(), data };
        return snapshot;
      })
      .finally(() => { refreshInFlight = null; });
  }
  try {
    const snap = await refreshInFlight;
    return { data: snap.data, fetchedAt: snap.at, stale: false };
  } catch (err) {
    if (snapshot) return { data: snapshot.data, fetchedAt: snapshot.at, stale: true };
    throw err;
  }
}

export async function getChainHead() {
  const header = await rpc("chain_getHeader");
  return parseInt(header.number, 16);
}
