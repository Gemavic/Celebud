// update-trackers: fills /trackers and the Move to Canada toolkit from
// official sources, once a day (pg_cron), with no editor typing numbers.
//
//   ngn-usd, ngn-gbp  Central Bank of Nigeria official rates (central rate)
//   ngn-cad           derived: CBN naira per US$ ÷ Bank of Canada CAD per US$
//                     (CBN publishes no Canadian dollar rate)
//   boc-rate          Bank of Canada policy interest rate (one row per change)
//   express-entry     every IRCC Express Entry round: minimum CRS + invitations
//   proof-of-funds    IRCC settlement funds table, dated by the page's own
//                     "Date modified", so a row appears only when IRCC changes it
//
// Every row carries the source URL it came from. Rows are upserted on
// (tracker, observed_on, label), so re-running is harmless. Each source is
// independent: one site being down never stops the others.
//
// POST body (optional): { "days": 120 } how far back to (re)load rates.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};

const CBN_API = 'https://www.cbn.gov.ng/api/GetAllExchangeRates';
const CBN_PAGE = 'https://www.cbn.gov.ng/rates/ExchRateByCurrency.html';
const BOC_FX = 'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json';
const BOC_FX_PAGE = 'https://www.bankofcanada.ca/rates/exchange/daily-exchange-rates/';
const BOC_RATE = 'https://www.bankofcanada.ca/valet/observations/V39079/json';
const BOC_RATE_PAGE = 'https://www.bankofcanada.ca/core-functions/monetary-policy/key-interest-rate/';
const EE_JSON = 'https://www.canada.ca/content/dam/ircc/documents/json/ee_rounds_123_en.json';
const EE_PAGE = 'https://www.canada.ca/en/immigration-refugees-citizenship/corporate/mandate/policies-operational-instructions-agreements/ministerial-instructions/express-entry-rounds.html';
const POF_PAGE = 'https://www.canada.ca/en/immigration-refugees-citizenship/services/immigrate-canada/express-entry/documents/proof-funds.html';

const UA = { 'User-Agent': 'CelebUD-Trackers/1.0 (+https://celebud.com/trackers)', 'Accept': '*/*' };

interface Row { tracker: string; observed_on: string; value: number; label: string; extra?: number | null; source_url: string; note?: string | null }

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const num = (s: unknown) => {
  const n = Number(String(s ?? '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};

async function getJson(url: string) {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return await r.json();
}

// --- CBN: naira per US$ and per £ (central rate) -------------------------
async function cbn(since: string) {
  const all = (await getJson(CBN_API)) as Array<{ currency: string; ratedate: string; centralrate: string }>;
  const pick = (name: string) => {
    const by = new Map<string, number>();
    for (const r of all) {
      if (String(r.currency).trim().toUpperCase() !== name) continue;
      const d = String(r.ratedate).slice(0, 10);
      const v = num(r.centralrate);
      if (d >= since && v > 0) by.set(d, v);
    }
    return by;
  };
  return { usd: pick('US DOLLAR'), gbp: pick('POUNDS STERLING') };
}

// --- Bank of Canada: CAD per US$ by day ------------------------------------
async function bocUsdCad(since: string) {
  const j = await getJson(`${BOC_FX}?start_date=${since}`);
  const by = new Map<string, number>();
  for (const o of j.observations || []) {
    const v = num(o?.FXUSDCAD?.v);
    if (o?.d && v > 0) by.set(o.d, v);
  }
  return by;
}

// --- Bank of Canada policy rate: one row per change, plus the latest -------
async function bocPolicy(): Promise<Row[]> {
  const j = await getJson(`${BOC_RATE}?start_date=2022-01-01`);
  const obs = (j.observations || [])
    .map((o: { d: string; V39079?: { v: string } }) => ({ d: o.d, v: num(o.V39079?.v) }))
    .filter((o: { v: number }) => Number.isFinite(o.v))
    .sort((a: { d: string }, b: { d: string }) => a.d.localeCompare(b.d));
  const rows: Row[] = [];
  let prev: number | null = null;
  for (const o of obs) {
    if (prev === null || o.v !== prev) {
      rows.push({ tracker: 'boc-rate', observed_on: o.d, value: o.v, label: 'Policy rate (%)', source_url: BOC_RATE_PAGE, note: prev === null ? 'Rate in force' : `Changed from ${prev.toFixed(2)}%` });
      prev = o.v;
    }
  }
  return rows;
}

// --- IRCC Express Entry rounds --------------------------------------------
async function expressEntry(): Promise<Row[]> {
  const j = await getJson(EE_JSON);
  const rounds = (j.rounds || j.Rounds || []) as Array<Record<string, unknown>>;
  const rows: Row[] = [];
  for (const r of rounds) {
    const d = String(r.drawDate ?? '').slice(0, 10);
    const crs = num(r.drawCRS);
    const size = num(r.drawSize);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !(crs > 0)) continue;
    if (d < '2024-01-01') continue;
    const name = String(r.drawName ?? 'Draw').replace(/\s+/g, ' ').trim().slice(0, 100);
    const no = r.drawNumber ? ` #${String(r.drawNumber).trim()}` : '';
    rows.push({
      tracker: 'express-entry', observed_on: d, value: crs, label: `${name}${no}`.slice(0, 120),
      extra: size > 0 ? size : null, source_url: EE_PAGE, note: null,
    });
  }
  return rows;
}

// --- IRCC proof of funds ---------------------------------------------------
async function proofOfFunds(): Promise<Row[]> {
  const r = await fetch(POF_PAGE, { headers: UA });
  if (!r.ok) throw new Error(`proof of funds -> HTTP ${r.status}`);
  const html = await r.text();
  const modified = (html.match(/dateModified[^>]*>\s*(\d{4}-\d{2}-\d{2})/) || html.match(/Date modified:[\s\S]{0,200}?(\d{4}-\d{2}-\d{2})/) || [])[1];
  if (!modified) throw new Error('proof of funds: no Date modified on page');
  // The first table on the page is "Number of family members | Funds required".
  const table = (html.match(/<table[\s\S]*?<\/table>/i) || [])[0] || '';
  const rows: Row[] = [];
  for (const tr of table.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
    const cells = (tr.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim());
    if (cells.length < 2) continue;
    const who = cells[0];
    const amount = num(cells[1]);
    if (!(amount > 1000)) continue;
    const label = /^\d+$/.test(who) ? `${who} ${who === '1' ? 'person' : 'people'}` : who.slice(0, 120);
    rows.push({ tracker: 'proof-of-funds', observed_on: modified, value: amount, label, source_url: POF_PAGE, note: 'Canadian dollars' });
  }
  if (rows.length < 5) throw new Error(`proof of funds: parsed only ${rows.length} rows`);
  return rows;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  let days = 120;
  try { const b = await req.json(); if (b?.days) days = Math.min(730, Math.max(3, Number(b.days))); } catch { /* no body */ }
  const since = isoDay(new Date(Date.now() - days * 86400000));

  const report: Record<string, string> = {};
  const save = async (name: string, rows: Row[]) => {
    if (!rows.length) { report[name] = 'no rows'; return; }
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await supabase.from('tracker_entries')
        .upsert(rows.slice(i, i + 200), { onConflict: 'tracker,observed_on,label' });
      if (error) throw new Error(error.message);
    }
    report[name] = `${rows.length} rows, latest ${rows.map((r) => r.observed_on).sort().pop()}`;
  };
  const run = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (e) { report[name] = `FAILED: ${e instanceof Error ? e.message : String(e)}`; console.error(name, e); }
  };

  await run('cbn+boc fx', async () => {
    const [c, fx] = await Promise.all([cbn(since), bocUsdCad(since).catch(() => new Map<string, number>())]);
    const rows: Row[] = [];
    for (const [d, v] of c.usd) rows.push({ tracker: 'ngn-usd', observed_on: d, value: v, label: 'Official (CBN)', source_url: CBN_PAGE });
    for (const [d, v] of c.gbp) rows.push({ tracker: 'ngn-gbp', observed_on: d, value: v, label: 'Official (CBN)', source_url: CBN_PAGE });
    for (const [d, usd] of c.usd) {
      const cadPerUsd = fx.get(d);
      if (cadPerUsd) rows.push({
        tracker: 'ngn-cad', observed_on: d, value: Math.round((usd / cadPerUsd) * 100) / 100, label: 'Official (CBN ÷ Bank of Canada)',
        source_url: BOC_FX_PAGE, note: `CBN ₦${usd} per US$ ÷ Bank of Canada C$${cadPerUsd} per US$`,
      });
    }
    await save('fx', rows);
  });
  await run('boc-rate', async () => save('boc-rate', await bocPolicy()));
  await run('express-entry', async () => save('express-entry', await expressEntry()));
  await run('proof-of-funds', async () => save('proof-of-funds', await proofOfFunds()));

  const failed = Object.values(report).some((v) => v.startsWith('FAILED'));
  return new Response(JSON.stringify({ ok: !failed, since, report }), {
    status: failed ? 207 : 200, headers: { ...cors, 'Content-Type': 'application/json' },
  });
});
