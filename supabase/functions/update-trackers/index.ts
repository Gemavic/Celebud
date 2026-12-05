// update-trackers: fills /trackers and the Move to Canada toolkit from
// official sources, once a day (pg_cron), with no editor typing numbers.
//
//   ngn-usd, ngn-gbp  Central Bank of Nigeria official rates (central rate)
//   ngn-cad           derived: CBN naira per US$ ÷ Bank of Canada CAD per US$
//                     (CBN publishes no Canadian dollar rate)
//   boc-rate          Bank of Canada policy interest rate (one row per change)
//   express-entry     every IRCC Express Entry round: minimum CRS + invitations
//   proof-of-funds    IRCC settlement funds table, stored again only when
//                     IRCC changes the amounts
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

// IRCC spells the same draw type differently from round to round
// ("French language proficiency" / "French-Language proficiency",
// "Trade" / "Trades occupations"), which would split one type into several
// lines on the chart.
const DRAW_NAMES: Record<string, string> = {
  'french language proficiency': 'French-language proficiency',
  'healthcare and social services occupations': 'Healthcare and social services occupations',
  'trade occupations': 'Trade occupations',
  'trades occupations': 'Trade occupations',
  'transport occupations': 'Transport occupations',
  'education occupations': 'Education occupations',
  'stem occupations': 'STEM occupations',
};
const canonicalDraw = (n: string) => DRAW_NAMES[n.toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ').trim()] || n;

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
    // The label is the draw type alone ("Canadian Experience Class"), so
    // draws of one type chart as one line; IRCC's yearly "2026-Version 3"
    // suffix and the round number go in the note.
    const raw = String(r.drawName ?? 'Draw').replace(/\s+/g, ' ').trim();
    const stripped = raw.replace(/,?\s*\(?\d{4}\s*-\s*Version\s*\d+\)?/i, '').replace(/\s*\(Version\s*\d+\)/i, '')
      .trim().slice(0, 120) || 'Draw';
    const name = canonicalDraw(stripped);
    const no = r.drawNumber ? `Round #${String(r.drawNumber).trim()}` : '';
    rows.push({
      tracker: 'express-entry', observed_on: d, value: crs, label: name,
      extra: size > 0 ? size : null, source_url: EE_PAGE, note: [no, raw !== name ? raw : ''].filter(Boolean).join(' · ').slice(0, 300) || null,
    });
  }
  return rows;
}

// --- IRCC proof of funds ---------------------------------------------------
// Parsed from IRCC's table. A new set of rows is stored (dated today) only
// when the amounts differ from the last stored set, so the history shows
// exactly when IRCC changed them.
async function proofOfFunds(supabase: ReturnType<typeof createClient>): Promise<Row[]> {
  const r = await fetch(POF_PAGE, { headers: { ...UA, 'Accept': 'text/html', 'Accept-Language': 'en-CA,en;q=0.9' } });
  if (!r.ok) throw new Error(`proof of funds -> HTTP ${r.status}`);
  const html = await r.text();
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
  const table = tables.find((t) => /family members/i.test(t)) || tables[0] || '';
  const parsed: { label: string; value: number }[] = [];
  for (const tr of table.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
    const cells = (tr.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ').trim());
    if (cells.length < 2) continue;
    const who = cells[0];
    // Only family-size rows ("1".."7") and the per-extra-person row; the
    // header row's "effective July 7, 2025" would otherwise read as a number.
    if (!/^\d+$/.test(who) && !/additional/i.test(who)) continue;
    const amount = num(cells[1]);
    if (!(amount > 1000)) continue;
    const label = /^\d+$/.test(who) ? `${who} ${who === '1' ? 'person' : 'people'}` : 'Each additional person';
    parsed.push({ label, value: amount });
  }
  if (parsed.length < 5) {
    const title = (html.match(/<title>([^<]*)/i) || [])[1] || '';
    throw new Error(`proof of funds: parsed ${parsed.length} rows (page ${html.length} bytes, ${tables.length} tables, title "${title.slice(0, 80)}")`);
  }
  const { data: last } = await supabase.from('tracker_entries').select('observed_on, label, value')
    .eq('tracker', 'proof-of-funds').order('observed_on', { ascending: false }).limit(20);
  const lastDay = last?.[0]?.observed_on;
  const lastSet = new Map((last || []).filter((x) => x.observed_on === lastDay).map((x) => [x.label, Number(x.value)]));
  const same = lastSet.size === parsed.length && parsed.every((p) => lastSet.get(p.label) === p.value);
  if (same) return [];
  const today = isoDay(new Date());
  return parsed.map((p) => ({ tracker: 'proof-of-funds', observed_on: today, value: p.value, label: p.label, source_url: POF_PAGE, note: 'Canadian dollars' }));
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
  // Every currency against the Canadian dollar, for the Move to Canada
  // toolkit's proof of funds. Official rates win over the reference rate.
  await run('fx-all', async () => {
    const asOf = isoDay(new Date());
    const rows = new Map<string, { code: string; per_cad: number; source: string; source_url: string; as_of: string; updated_at: string }>();
    const now = new Date().toISOString();
    const er = await getJson('https://open.er-api.com/v6/latest/CAD');
    const erDay = er.time_last_update_unix ? isoDay(new Date(er.time_last_update_unix * 1000)) : asOf;
    for (const [code, v] of Object.entries(er.rates || {})) {
      if (/^[A-Z]{3}$/.test(code) && Number(v) > 0) rows.set(code, { code, per_cad: Number(v), source: 'ExchangeRate-API daily reference rate', source_url: 'https://www.exchangerate-api.com', as_of: erDay, updated_at: now });
    }
    const boc = await getJson(`https://www.bankofcanada.ca/valet/observations/group/FX_RATES_DAILY/json?start_date=${isoDay(new Date(Date.now() - 10 * 86400000))}`);
    for (const o of boc.observations || []) {
      for (const [k, val] of Object.entries(o)) {
        const m = k.match(/^FX([A-Z]{3})CAD$/);
        const cadPer = num((val as { v?: string })?.v);
        if (m && cadPer > 0) rows.set(m[1], { code: m[1], per_cad: 1 / cadPer, source: 'Bank of Canada', source_url: BOC_FX_PAGE, as_of: o.d, updated_at: now });
      }
    }
    const { data: ngn } = await supabase.from('tracker_entries').select('value, observed_on').eq('tracker', 'ngn-cad').order('observed_on', { ascending: false }).limit(1).maybeSingle();
    if (ngn) rows.set('NGN', { code: 'NGN', per_cad: Number(ngn.value), source: 'Central Bank of Nigeria ÷ Bank of Canada (official)', source_url: CBN_PAGE, as_of: ngn.observed_on, updated_at: now });
    rows.set('CAD', { code: 'CAD', per_cad: 1, source: 'Canadian dollar', source_url: BOC_FX_PAGE, as_of: asOf, updated_at: now });
    const list = [...rows.values()];
    const { error } = await supabase.from('fx_rates').upsert(list, { onConflict: 'code' });
    if (error) throw new Error(error.message);
    report['fx-all'] = `${list.length} currencies`;
  });
  await run('boc-rate', async () => save('boc-rate', await bocPolicy()));
  await run('express-entry', async () => save('express-entry', await expressEntry()));
  await run('proof-of-funds', async () => { const rows = await proofOfFunds(supabase); if (rows.length) await save('proof-of-funds', rows); else report['proof-of-funds'] = 'unchanged'; });

  const failed = Object.values(report).some((v) => v.startsWith('FAILED'));
  return new Response(JSON.stringify({ ok: !failed, since, report }), {
    status: failed ? 207 : 200, headers: { ...cors, 'Content-Type': 'application/json' },
  });
});
