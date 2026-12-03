// SubnetScout — zero-dependency Node server.
// Serves the web app and a small JSON API:
//   GET /api/subnets            all subnets with health scores (cached)
//   GET /api/subnet/:netuid     one subnet, explained
//   GET /api/brief              plain-language network brief + leaders
//   GET /api/health             service + chain status
// All chain data is read server-side from the public Bittensor entrypoint.

import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { getNetworkSnapshot, getChainHead } from "./lib/chain.js";
import { scoreSubnets, buildBrief, explainSubnet } from "./lib/scout.js";

// Minimal .env loader (no dependency): KEY=VALUE lines.
try {
  const envText = await readFile(new URL("./.env", import.meta.url), "utf8");
  for (const line of envText.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {
  /* no .env file — defaults are fine */
}

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = join(fileURLToPath(new URL(".", import.meta.url)), "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

// Fetch the snapshot and make sure health scores are computed on it.
async function loadScored() {
  const { data, fetchedAt, stale } = await getNetworkSnapshot();
  if (!data.subnets[0]?.health) scoreSubnets(data.subnets);
  return { data, fetchedAt, stale };
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]
  try {
    if (parts[1] === "health") {
      let block = null;
      try {
        block = await getChainHead();
      } catch {
        /* chain unreachable — report degraded, don't crash */
      }
      return sendJSON(res, 200, {
        ok: true,
        service: "subnet-scout",
        chain: "Bittensor (Finney)",
        block,
        time: new Date().toISOString(),
      });
    }

    if (parts[1] === "subnets") {
      const { data, fetchedAt, stale } = await loadScored();
      const sort = url.searchParams.get("sort") || "emission";
      const subnets = [...data.subnets];
      if (sort === "health") subnets.sort((a, b) => b.health.score - a.health.score);
      else if (sort === "pool") subnets.sort((a, b) => b.poolTao - a.poolTao);
      else if (sort === "netuid") subnets.sort((a, b) => a.netuid - b.netuid);
      else subnets.sort((a, b) => b.emissionShare - a.emissionShare);
      return sendJSON(res, 200, {
        subnets,
        block: data.block,
        subnetCount: data.subnetCount,
        totalPoolTao: Math.round(data.totalPoolTao),
        taoPrice: data.taoPrice,
        fetchedAt,
        stale,
        source: "Bittensor chain (public Finney entrypoint)",
      });
    }

    if (parts[1] === "subnet" && parts[2]) {
      const netuid = Number(parts[2]);
      if (!Number.isInteger(netuid) || netuid < 0) {
        return sendJSON(res, 400, { error: "netuid must be a non-negative integer." });
      }
      const { data, fetchedAt, stale } = await loadScored();
      const subnet = data.subnets.find((s) => s.netuid === netuid);
      if (!subnet) return sendJSON(res, 404, { error: `Subnet ${netuid} is not registered.` });
      return sendJSON(res, 200, { subnet, explain: explainSubnet(subnet), fetchedAt, stale });
    }

    if (parts[1] === "brief") {
      const { data, fetchedAt, stale } = await loadScored();
      return sendJSON(res, 200, { ...buildBrief(data), fetchedAt, stale });
    }

    return sendJSON(res, 404, { error: "Unknown API route." });
  } catch (err) {
    return sendJSON(res, err.status || 502, { error: err.message });
  }
}

async function handleStatic(res, url) {
  let path = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = normalize(join(PUBLIC_DIR, path));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  try {
    const data = await readFile(filePath);
    res.writeHead(200, { "content-type": MIME[extname(filePath)] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname.startsWith("/api/")) return handleApi(req, res, url);
  return handleStatic(res, url);
});

server.listen(PORT, () => {
  console.log(`SubnetScout running at http://localhost:${PORT}`);
});
