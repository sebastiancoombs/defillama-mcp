// DeFiLlama Public API client. No key, no rate limit specified beyond fair-use.
// Bases: api.llama.fi (TVL/protocols), yields.llama.fi (pools), stablecoins.llama.fi.

const TVL_BASE = "https://api.llama.fi";
const YIELDS_BASE = "https://yields.llama.fi";
const STABLE_BASE = "https://stablecoins.llama.fi";

async function callJson(url) {
  const res = await fetch(url, { headers: { accept: "application/json", "user-agent": "money-tree/defillama-mcp" } });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const e = new Error(`DeFiLlama upstream ${res.status}: ${text.slice(0, 240)}`);
    e.status = 502;
    throw e;
  }
  return res.json();
}

export async function fetchDefillamaProtocols({ category, chain, min_tvl_usd, limit }) {
  const data = await callJson(`${TVL_BASE}/protocols`);
  let rows = Array.isArray(data) ? data : [];
  if (category) {
    const needle = String(category).toLowerCase();
    rows = rows.filter((r) => (r.category || "").toLowerCase().includes(needle));
  }
  if (chain) {
    const needle = String(chain).toLowerCase();
    rows = rows.filter((r) => Array.isArray(r.chains) && r.chains.some((c) => String(c).toLowerCase() === needle));
  }
  if (typeof min_tvl_usd === "number" && Number.isFinite(min_tvl_usd)) {
    rows = rows.filter((r) => Number(r.tvl) >= min_tvl_usd);
  }
  const cap = Math.max(1, Math.min(500, Number(limit) || 100));
  rows = rows.slice(0, cap).map((r) => ({
    name: r.name,
    slug: r.slug,
    category: r.category,
    chains: r.chains,
    tvl: r.tvl,
    change_1d: r.change_1d,
    change_7d: r.change_7d,
    change_1m: r.change_1m,
    chain_tvls: r.chainTvls,
    audits: r.audits,
    url: r.url,
  }));
  return { source: "defillama.com", endpoint: "protocols", count: rows.length, results: rows };
}

export async function fetchDefillamaProtocolBySlug({ slug }) {
  if (!slug) { const e = new Error("`slug` is required"); e.status = 400; throw e; }
  const data = await callJson(`${TVL_BASE}/protocol/${encodeURIComponent(String(slug))}`);
  return { source: "defillama.com", endpoint: "protocol/:slug", slug, data };
}

export async function fetchDefillamaYieldsPools({ chain, project, min_tvl_usd, min_apy, limit }) {
  const data = await callJson(`${YIELDS_BASE}/pools`);
  let rows = Array.isArray(data?.data) ? data.data : [];
  if (chain) {
    const needle = String(chain).toLowerCase();
    rows = rows.filter((r) => String(r.chain || "").toLowerCase() === needle);
  }
  if (project) {
    const needle = String(project).toLowerCase();
    rows = rows.filter((r) => String(r.project || "").toLowerCase().includes(needle));
  }
  if (typeof min_tvl_usd === "number" && Number.isFinite(min_tvl_usd)) {
    rows = rows.filter((r) => Number(r.tvlUsd) >= min_tvl_usd);
  }
  if (typeof min_apy === "number" && Number.isFinite(min_apy)) {
    rows = rows.filter((r) => Number(r.apy) >= min_apy);
  }
  // Sort by APY desc by default to surface top yields.
  rows.sort((a, b) => Number(b.apy || 0) - Number(a.apy || 0));
  const cap = Math.max(1, Math.min(500, Number(limit) || 50));
  rows = rows.slice(0, cap).map((r) => ({
    pool_id: r.pool,
    chain: r.chain,
    project: r.project,
    symbol: r.symbol,
    tvl_usd: r.tvlUsd,
    apy: r.apy,
    apy_base: r.apyBase,
    apy_reward: r.apyReward,
    stablecoin: r.stablecoin,
    il_risk: r.ilRisk,
    exposure: r.exposure,
    underlying_tokens: r.underlyingTokens,
    reward_tokens: r.rewardTokens,
  }));
  return { source: "defillama.com", endpoint: "yields/pools", count: rows.length, results: rows };
}

export async function fetchDefillamaChainsTvl({ limit }) {
  const data = await callJson(`${TVL_BASE}/chains`);
  let rows = Array.isArray(data) ? data : [];
  rows.sort((a, b) => Number(b.tvl || 0) - Number(a.tvl || 0));
  const cap = Math.max(1, Math.min(500, Number(limit) || 50));
  rows = rows.slice(0, cap).map((r) => ({
    name: r.name,
    chain_id: r.chainId,
    token_symbol: r.tokenSymbol,
    cmc_id: r.cmcId,
    tvl: r.tvl,
  }));
  return { source: "defillama.com", endpoint: "chains", count: rows.length, results: rows };
}

export async function fetchDefillamaStablecoins({ include_prices, limit }) {
  const params = new URLSearchParams();
  if (include_prices) params.set("includePrices", "true");
  const qs = params.toString();
  const url = `${STABLE_BASE}/stablecoins${qs ? `?${qs}` : ""}`;
  const data = await callJson(url);
  let rows = Array.isArray(data?.peggedAssets) ? data.peggedAssets : [];
  rows.sort((a, b) => Number(b?.circulating?.peggedUSD || 0) - Number(a?.circulating?.peggedUSD || 0));
  const cap = Math.max(1, Math.min(500, Number(limit) || 50));
  rows = rows.slice(0, cap).map((r) => ({
    id: r.id,
    name: r.name,
    symbol: r.symbol,
    peg_type: r.pegType,
    peg_mechanism: r.pegMechanism,
    chains: r.chains,
    circulating_usd: r?.circulating?.peggedUSD ?? null,
    circulating_prev_day_usd: r?.circulatingPrevDay?.peggedUSD ?? null,
    circulating_prev_week_usd: r?.circulatingPrevWeek?.peggedUSD ?? null,
    circulating_prev_month_usd: r?.circulatingPrevMonth?.peggedUSD ?? null,
    chain_circulating: r.chainCirculating,
    price: r.price,
  }));
  return { source: "defillama.com", endpoint: "stablecoins", count: rows.length, results: rows };
}
