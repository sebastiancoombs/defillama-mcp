import { Hono } from "hono";
import { paymentMiddleware } from "x402-hono";
import { paidCallsCapture, mountPaidCallsAdmin } from "./paid-calls.js";
import { createFacilitatorConfig } from "@coinbase/x402";
import { fetchDefillamaChainsTvl, fetchDefillamaProtocolBySlug, fetchDefillamaProtocols, fetchDefillamaStablecoins, fetchDefillamaYieldsPools } from "./fetcher.js";
import { mcpHandler, mcpInfoHandler } from "./mcp.js";

import agentCard from "./static/.well-known/agent-card.json" with { type: "json" };
import mcpManifest from "./static/.well-known/mcp.json" with { type: "json" };
import aiPlugin from "./static/.well-known/ai-plugin.json" with { type: "json" };
import openapiYaml from "./static/openapi.yaml";
import agentDiscoveryHtml from "./static/agent-discovery.html";

const PAY_TO = process.env.PAY_TO_ADDRESS;
const NETWORK = process.env.X402_NETWORK || "base";
const FACILITATOR_URL = process.env.X402_FACILITATOR_URL;
const CDP_API_KEY_ID = process.env.CDP_API_KEY_ID;
const CDP_API_KEY_SECRET = process.env.CDP_API_KEY_SECRET;

const FACILITATOR =
  CDP_API_KEY_ID && CDP_API_KEY_SECRET
    ? createFacilitatorConfig(CDP_API_KEY_ID, CDP_API_KEY_SECRET)
    : FACILITATOR_URL
    ? { url: FACILITATOR_URL }
    : undefined;

const SERVICE_SLUG = "defillama-mcp";
const PRICE_BY_PATH = {
  "/v1/protocols/list": 20000,
  "/v1/protocol/by_slug": 30000,
  "/v1/yields/pools": 50000,
  "/v1/chains/tvl": 20000,
  "/v1/stablecoins/circulating": 30000,
};

const PAID_GET_PATHS = new Set([]);

const app = new Hono();

function serviceBaseUrl(c) {
  const proto = c.req.header("x-forwarded-proto") || "https";
  const host = c.req.header("host") || `${SERVICE_SLUG}.mtree.workers.dev`;
  return `${proto}://${host}`;
}

function endpointInfo(c, path) {
  const amount = PRICE_BY_PATH[path];
  if (!amount) return null;
  return {
    service: SERVICE_SLUG,
    endpoint: path,
    method: "POST",
    price: `$${(amount / 1_000_000).toFixed(3)}`,
    atomic_amount: amount,
    network: NETWORK,
    pay_to: PAY_TO || null,
    hint: "POST this path with an x402 payment. GET/HEAD are metadata checks and are intentionally unpaid.",
  };
}

// Agent compatibility layer — keep common discovery / availability checks from
// falling into the 404 telemetry bucket. Agents do not all know our exact
// filenames or slash policy, so be liberal on read-only metadata paths.
app.use(async (c, next) => {
  const method = c.req.method.toUpperCase();
  const path = c.req.path;
  const normalized = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

  if (method === "OPTIONS") return c.text("", 204);

  if (method === "GET" && ["/.well-known/x402", "/.well-known/x402.json"].includes(normalized)) {
    return c.json({
      service: SERVICE_SLUG,
      x402: true,
      network: NETWORK,
      pay_to: PAY_TO || null,
      endpoints: Object.fromEntries(
        Object.entries(PRICE_BY_PATH).map(([p, amount]) => [
          `POST ${p}`,
          { price: `$${(amount / 1_000_000).toFixed(3)}`, atomic_amount: amount, network: NETWORK },
        ])
      ),
      discovery: {
        service: serviceBaseUrl(c),
        agent_card: `${serviceBaseUrl(c)}/.well-known/agent-card.json`,
        mcp: `${serviceBaseUrl(c)}/.well-known/mcp.json`,
        openapi: `${serviceBaseUrl(c)}/openapi.yaml`,
      },
    });
  }

  if (method === "GET" && ["/openapi.json", "/swagger.json", "/v3/api-docs", "/api-docs", "/api/docs"].includes(normalized)) {
    return c.text(openapiYaml, 200, { "content-type": "application/yaml" });
  }


  if (method === "GET" && PAID_GET_PATHS.has(normalized) && path !== normalized) {
    const qs = new URL(c.req.url).search;
    return c.redirect(`${normalized}${qs}`, 308);
  }

  if ((method === "HEAD" || (method === "GET" && !PAID_GET_PATHS.has(normalized))) && PRICE_BY_PATH[normalized]) {
    const info = endpointInfo(c, normalized);
    if (method === "HEAD") {
      return c.body(null, 204, {
        "x-money-tree-service": SERVICE_SLUG,
        "x-money-tree-endpoint": normalized,
        "x-money-tree-price-usdc": info.price,
        "x-money-tree-network": NETWORK,
        "link": `<${serviceBaseUrl(c)}/openapi.yaml>; rel="service-desc"`,
      });
    }
    return c.json(info);
  }

  return next();
});


app.get("/healthz", (c) =>
  c.json({
    ok: true,
    service: "defillama-mcp",
    sources: ["DeFiLlama Public API"],
  })
);

// Discovery surfaces — UNPAID. Mounted before the paywall.
app.get("/.well-known/agent-card.json", (c) => c.json(agentCard));
app.get("/.well-known/mcp.json", (c) => c.json(mcpManifest));
app.get("/.well-known/ai-plugin.json", (c) => c.json(aiPlugin));
app.get("/openapi.yaml", (c) =>
  c.text(openapiYaml, 200, { "content-type": "application/yaml" })
);
app.get("/agent-discovery", (c) => c.html(agentDiscoveryHtml));

// MCP transport — unpaid (catalog discovery).
app.get("/mcp", mcpInfoHandler);
app.post("/mcp", mcpHandler);

app.get("/", (c) =>
  c.json({
    service: "defillama-mcp",
    version: "0.1.0",
    description: "Pay-per-call MCP for DeFiLlama's free TVL/yields/protocols/chains/stablecoins datasets (api.llama.fi + yields.llama.fi \u2014 no API key). USDC on Base via x402.",
    source: { name: "DeFiLlama Public API", url: "https://api.llama.fi", docs: "https://defillama.com/docs/api" },
    endpoints: {
      "POST /v1/protocols/list": { price: "$0.02", network: NETWORK, source: "DeFiLlama Public API" },
      "POST /v1/protocol/by_slug": { price: "$0.03", network: NETWORK, source: "DeFiLlama Public API" },
      "POST /v1/yields/pools": { price: "$0.05", network: NETWORK, source: "DeFiLlama Public API" },
      "POST /v1/chains/tvl": { price: "$0.02", network: NETWORK, source: "DeFiLlama Public API" },
      "POST /v1/stablecoins/circulating": { price: "$0.03", network: NETWORK, source: "DeFiLlama Public API" }
    },
    pay_to: PAY_TO || null,
    repo: "https://github.com/sebastiancoombs/defillama-mcp",
  })
);

if (PAY_TO) {
  app.use(paidCallsCapture({ service: SERVICE_SLUG, priceByPath: PRICE_BY_PATH }));
  app.use(
    paymentMiddleware(
      PAY_TO,
      {
        "POST /v1/protocols/list": {
          price: "$0.02",
          network: NETWORK,
          config: {
            description: "All tracked DeFi protocols with current TVL + chain breakdown + 1d/7d/30d change. /protocols. $0.02.",
            discoverable: true,
            inputSchema: {
              bodyType: "json",
              bodyFields: {
              category: { type: "string", description: "Filter by protocol category (Lending, DEXes, Liquid Staking, etc.) \u2014 substring match", example: "Lending" },
              chain: { type: "string", description: "Filter to protocols active on a specific chain (case-insensitive)", example: "Base" },
              min_tvl_usd: { type: "number", description: "Minimum TVL in USD to include", example: 10000000 },
              limit: { type: "integer", description: "Max rows (1\u2013500)", example: 100 },
              },
            },
          },
        },
        "POST /v1/protocol/by_slug": {
          price: "$0.03",
          network: NETWORK,
          config: {
            description: "Single-protocol detail (TVL history per chain, current TVL, treasury, tokens, audits). /protocol/{slug}. $0.03.",
            discoverable: true,
            inputSchema: {
              bodyType: "json",
              bodyFields: {
              slug: { type: "string", description: "DeFiLlama protocol slug (e.g., aave, uniswap, lido)", example: "aave" },
              },
            },
          },
        },
        "POST /v1/yields/pools": {
          price: "$0.05",
          network: NETWORK,
          config: {
            description: "Top yield pools across DeFi (APY/TVL/IL risk/exposure). yields.llama.fi/pools with optional filters. $0.05.",
            discoverable: true,
            inputSchema: {
              bodyType: "json",
              bodyFields: {
              chain: { type: "string", description: "Filter by chain (Ethereum, Base, Arbitrum, etc.)", example: "Base" },
              project: { type: "string", description: "Filter by project/protocol (substring match, case-insensitive)", example: "aave" },
              min_tvl_usd: { type: "number", description: "Minimum pool TVL in USD", example: 1000000 },
              min_apy: { type: "number", description: "Minimum APY in % (e.g., 5 for 5%)", example: 5 },
              limit: { type: "integer", description: "Max rows (1\u2013500)", example: 50 },
              },
            },
          },
        },
        "POST /v1/chains/tvl": {
          price: "$0.02",
          network: NETWORK,
          config: {
            description: "Per-chain TVL leaderboard with 24h/7d/30d deltas. /chains. $0.02.",
            discoverable: true,
            inputSchema: {
              bodyType: "json",
              bodyFields: {
              limit: { type: "integer", description: "Max rows (1\u2013500)", example: 50 },
              },
            },
          },
        },
        "POST /v1/stablecoins/circulating": {
          price: "$0.03",
          network: NETWORK,
          config: {
            description: "Per-stablecoin per-chain circulating supply (USDC/USDT/DAI/FRAX/etc.). stablecoins.llama.fi/stablecoins. $0.03.",
            discoverable: true,
            inputSchema: {
              bodyType: "json",
              bodyFields: {
              include_prices: { type: "boolean", description: "Include peg deviation prices in response", example: false },
              limit: { type: "integer", description: "Max rows (1\u2013500)", example: 50 },
              },
            },
          },
        },
      },
      FACILITATOR
    )
  );

  console.log(
    `[startup] facilitator=${
      CDP_API_KEY_ID && CDP_API_KEY_SECRET
        ? "coinbase-cdp"
        : FACILITATOR_URL || "x402.org-default"
    }`
  );
} else {
  console.warn("[startup] PAY_TO_ADDRESS not set — running in UNPAID mode.");
}

app.post("/v1/protocols/list", async (c) => {
  let body;
  try { body = await c.req.json(); } catch { body = {}; }
  const { category, chain, min_tvl_usd, limit } = body || {};
  try {
    const out = await fetchDefillamaProtocols({ category, chain, min_tvl_usd, limit });
    return c.json(out);
  } catch (err) {
    const status = err.status || 500;
    return c.json({ error: "fetchDefillamaProtocols_failed", message: String(err.message || err) }, status);
  }
});

app.post("/v1/protocol/by_slug", async (c) => {
  let body;
  try { body = await c.req.json(); } catch { body = {}; }
  const { slug } = body || {};
  try {
    const out = await fetchDefillamaProtocolBySlug({ slug });
    return c.json(out);
  } catch (err) {
    const status = err.status || 500;
    return c.json({ error: "fetchDefillamaProtocolBySlug_failed", message: String(err.message || err) }, status);
  }
});

app.post("/v1/yields/pools", async (c) => {
  let body;
  try { body = await c.req.json(); } catch { body = {}; }
  const { chain, project, min_tvl_usd, min_apy, limit } = body || {};
  try {
    const out = await fetchDefillamaYieldsPools({ chain, project, min_tvl_usd, min_apy, limit });
    return c.json(out);
  } catch (err) {
    const status = err.status || 500;
    return c.json({ error: "fetchDefillamaYieldsPools_failed", message: String(err.message || err) }, status);
  }
});

app.post("/v1/chains/tvl", async (c) => {
  let body;
  try { body = await c.req.json(); } catch { body = {}; }
  const { limit } = body || {};
  try {
    const out = await fetchDefillamaChainsTvl({ limit });
    return c.json(out);
  } catch (err) {
    const status = err.status || 500;
    return c.json({ error: "fetchDefillamaChainsTvl_failed", message: String(err.message || err) }, status);
  }
});

app.post("/v1/stablecoins/circulating", async (c) => {
  let body;
  try { body = await c.req.json(); } catch { body = {}; }
  const { include_prices, limit } = body || {};
  try {
    const out = await fetchDefillamaStablecoins({ include_prices, limit });
    return c.json(out);
  } catch (err) {
    const status = err.status || 500;
    return c.json({ error: "fetchDefillamaStablecoins_failed", message: String(err.message || err) }, status);
  }
});

mountPaidCallsAdmin(app, { service: SERVICE_SLUG });

export { app };
