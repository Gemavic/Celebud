// scholarship-check: keeps the Scholarship Finder true to official sources.
//
// For each scholarship it fetches the provider's own page (official_url plus
// any extra_urls), and when the page text has changed since the last check
// it asks Gemini to pull out ONLY what that text states: deadline, who can
// apply, requirements, documents, benefits, how to apply. Nothing is taken
// from anywhere else, and the model is told to leave a field empty rather
// than guess. A changed deadline or a page that stops loading is flagged for
// an editor (needs_review), and a listing whose page fails three checks in a
// row is unpublished.
//
// Body (all optional):
//   { "limit": 8 }         how many to check this run (oldest-checked first)
//   { "slug": "chevening-scholarships", "force": true }   one listing, re-extract
//   { "addUrl": "https://…", "source": "discovered" }    add a new listing from
//                                                          an official page (editor)
//   { "discover": true }   suggest new scholarships (unpublished, for review)
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};
const MODEL = 'gemini-flash-latest';
const UA = {
  'User-Agent': 'Mozilla/5.0 (compatible; CelebUD-ScholarshipCheck/1.0; +https://celebud.com/scholarships)',
  'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'en;q=0.9',
};
// Aggregator and lead-generation sites are never a source.
const NOT_OFFICIAL = /(scholarshipsads|opportunitydesk|scholars4dev|afterschoolafrica|scholarshipportal|scholarshipdb|myschoolgist|opportunitiesforafricans|youthop|worldscholarshipforum|scholarshiproar|scholarshipregion|studyportals|mastersportal|findamasters|wemakescholars|scholarship-positions|internationalscholarships|scholarshipset)\./i;

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function pageText(html: string) {
  const main = (html.match(/<main[\s\S]*?<\/main>/i) || [html])[0];
  return main
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(li)[^>]*>/gi, '\n- ').replace(/<\/(p|div|h\d|li|tr|section)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"').replace(/&[a-z]+;/g, ' ')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

async function fetchPage(url: string) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { headers: UA, redirect: 'follow', signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const html = await r.text();
    const title = (html.match(/<title[^>]*>([^<]*)/i) || [])[1]?.trim() || '';
    return { text: pageText(html).slice(0, 24000), title, finalUrl: r.url };
  } finally { clearTimeout(t); }
}

async function sha(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function gemini(key: string, system: string, user: string, tools?: unknown[]) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${key}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      ...(tools ? { tools } : {}),
      generationConfig: { temperature: 0.1, maxOutputTokens: 6000, ...(tools ? {} : { responseMimeType: 'application/json' }) },
    }),
  });
  if (!r.ok) throw new Error(`AI ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const d = await r.json();
  const text = (d?.candidates?.[0]?.content?.parts || []).map((p: { text?: string }) => p.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI returned no JSON');
  return JSON.parse(m[0]);
}

const EXTRACT_SYSTEM = `You read the text of a scholarship provider's OWN official web page and return facts as JSON.
Rules:
- Use ONLY what the text states. Never add knowledge from elsewhere. If the text does not state something, use null or [].
- Dates as YYYY-MM-DD, and ONLY when the text gives a full date including the year. If it gives a month without a year, or "usually in November", leave the date null and put the wording in deadline_note.
- "today" is given; status: "open" if applications are stated to be open now or the deadline is after today and the opening date is not in the future; "upcoming" if the text says applications will open later; "closed" if it says they are closed or the only deadline given has passed; "unverified" if the text does not say.
- eligible_countries: ISO 3166-1 alpha-2 codes only when the text lists countries (or names a group whose members it lists). eligibility_scope "all" only if the text says nationals of any country may apply; "list" when it names countries or regions; otherwise "unclear". Put the text's own words about who can apply in eligibility_note (one or two sentences).
- Write in plain British English, short sentences, no marketing. Lists: at most 8 items, each under 25 words.
Return exactly: {"is_scholarship_page":bool,"name":string|null,"summary":string|null (2-3 sentences: what it is, who it is for, what it pays for),"levels":["bachelor"|"master"|"phd"|"postdoc"|"short"],"funding":"full"|"partial"|"varies"|null,"host_countries":[string],"fields":string|null,"eligibility_scope":"all"|"list"|"unclear","eligible_countries":[string],"eligibility_note":string|null,"benefits":[string],"requirements":[string],"documents":[string],"how_to_apply":string|null,"opens_on":string|null,"deadline":string|null,"deadline_note":string|null,"status":"open"|"upcoming"|"closed"|"unverified"}`;

type Row = Record<string, unknown> & { id: string; slug: string; name: string; official_url: string; extra_urls: string[]; deadline: string | null; is_published: boolean; content_hash: string | null; check_error: string | null; source: string };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const key = Deno.env.get('GEMINI_API_KEY');
  if (!key) return json({ error: 'GEMINI_API_KEY is not configured' }, 500);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* none */ }
  const today = new Date().toISOString().slice(0, 10);

  // Adding, suggesting or re-extracting one listing is for signed-in
  // editors. The plain weekly check (cron) needs no more than the anon key.
  if (body.addUrl || body.discover || body.slug) {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const asUser = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: `Bearer ${token}` } } });
    const { data: ok } = await asUser.rpc('is_admin');
    if (ok !== true) return json({ error: 'Editors only.' }, 403);
  }

  // --- Suggest new scholarships (unpublished until an editor approves) ----
  if (body.discover) {
    const { data: known } = await sb.from('scholarships').select('name, official_url');
    const knownHosts = new Set((known || []).map((k) => { try { return new URL(k.official_url).hostname; } catch { return ''; } }));
    const out = await gemini(key,
      'You find fully or substantially funded international scholarships that are currently accepting or about to accept applications. Use Google Search. Return ONLY JSON: {"items":[{"name":string,"provider":string,"official_url":string}]} with up to 8 items. official_url MUST be on the provider\'s own website (a government, university, foundation or agency domain) — never a blog, news site or scholarship listing site.',
      `Today is ${today}. Skip these, already listed: ${(known || []).map((k) => k.name).join('; ')}.`,
      [{ google_search: {} }]);
    const added: string[] = [];
    for (const it of (out.items || []) as Array<{ name: string; provider: string; official_url: string }>) {
      try {
        const u = new URL(it.official_url);
        if (u.protocol !== 'https:' || NOT_OFFICIAL.test(u.hostname) || knownHosts.has(u.hostname) && (known || []).some((k) => k.official_url === it.official_url)) continue;
        const slug = String(it.name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
        if (slug.length < 3) continue;
        const { error } = await sb.from('scholarships').insert({ slug, name: String(it.name).slice(0, 200), provider: String(it.provider || '').slice(0, 200) || 'Unknown', official_url: u.toString(), source: 'discovered', needs_review: true, review_note: 'Suggested automatically: check that the link is the provider\'s own site before publishing.' });
        if (!error) added.push(it.name);
      } catch { /* bad url */ }
    }
    return json({ ok: true, suggested: added });
  }

  // --- Add one from an official link (editor) ---------------------------
  if (typeof body.addUrl === 'string') {
    const u = new URL(body.addUrl);
    if (NOT_OFFICIAL.test(u.hostname)) return json({ error: 'That is a scholarship listing site, not the provider\'s own website.' }, 400);
    const page = await fetchPage(u.toString());
    const x = await gemini(key, EXTRACT_SYSTEM, `today: ${today}\nURL: ${u}\nPAGE TITLE: ${page.title}\n\nPAGE TEXT:\n${page.text}`);
    if (!x.is_scholarship_page || !x.name) return json({ error: 'That page does not describe a scholarship.' }, 400);
    const slug = String(x.name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
    const { data, error } = await sb.from('scholarships').insert({ slug, name: x.name, provider: u.hostname.replace(/^www\./, ''), official_url: u.toString(), source: 'editor', needs_review: true, review_note: 'Added from a link: check the provider name and details, then publish.' }).select('slug').single();
    if (error) return json({ error: error.message }, 400);
    body.slug = data.slug; body.force = true;
  }

  // --- Check listings -------------------------------------------------------
  let q = sb.from('scholarships').select('*');
  q = typeof body.slug === 'string' ? q.eq('slug', body.slug) : q.order('last_checked_at', { ascending: true, nullsFirst: true }).limit(Math.min(20, Number(body.limit) || 8));
  const { data: rows, error } = await q;
  if (error) return json({ error: error.message }, 500);

  const report: Record<string, string> = {};
  for (const s of (rows || []) as Row[]) {
    try {
      const pages = [];
      // The official page must load; an extra page that fails is skipped.
      pages.push({ url: s.official_url, ...(await fetchPage(s.official_url)) });
      const extraFailed: string[] = [];
      for (const url of (s.extra_urls || []).slice(0, 2)) {
        try { pages.push({ url, ...(await fetchPage(url)) }); } catch (e) { extraFailed.push(`${url} (${e instanceof Error ? e.message : e})`); }
      }
      const text = pages.map((p) => `URL: ${p.url}\nPAGE TITLE: ${p.title}\n${p.text}`).join('\n\n=====\n\n');
      if (pages[0].text.length < 300) throw new Error('page has almost no readable text');
      const hash = await sha(pages.map((p) => p.text).join('|'));
      const now = new Date().toISOString();
      if (hash === s.content_hash && !body.force) {
        await sb.from('scholarships').update({ last_checked_at: now, check_error: null }).eq('id', s.id);
        report[s.slug] = 'unchanged';
        continue;
      }
      const x = await gemini(key, EXTRACT_SYSTEM, `today: ${today}\nScholarship: ${s.name}\n\n${text.slice(0, 40000)}`);
      if (!x.is_scholarship_page) throw new Error('page no longer describes this scholarship');
      const iso = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
      const arr = (v: unknown, n = 8) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, n) : []);
      const deadline = iso(x.deadline);
      let status = ['open', 'upcoming', 'closed', 'unverified'].includes(x.status) ? x.status : 'unverified';
      if (deadline && deadline < today) status = 'closed';
      const update: Record<string, unknown> = {
        summary: x.summary || null,
        eligibility_scope: ['all', 'list', 'unclear'].includes(x.eligibility_scope) ? x.eligibility_scope : 'unclear',
        eligible_countries: arr(x.eligible_countries, 250).map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)),
        eligibility_note: x.eligibility_note || null,
        fields: x.fields || null,
        benefits: arr(x.benefits), requirements: arr(x.requirements), documents: arr(x.documents),
        how_to_apply: x.how_to_apply || null,
        opens_on: iso(x.opens_on), deadline, deadline_note: x.deadline_note || null,
        status, content_hash: hash, last_checked_at: now, last_changed_at: now, check_error: null, updated_at: now,
      };
      const lv = arr(x.levels).filter((l) => ['bachelor', 'master', 'phd', 'postdoc', 'short'].includes(l));
      if (lv.length && !(s.levels as string[] || []).length) update.levels = lv;
      if (!(s.host_countries as string[] || []).length && arr(x.host_countries).length) update.host_countries = arr(x.host_countries);
      if (!s.funding && ['full', 'partial', 'varies'].includes(x.funding)) update.funding = x.funding;
      // A moved deadline on a live listing goes to an editor; the new
      // facts still show, since they come from the official page.
      if (s.is_published && s.deadline && deadline && s.deadline !== deadline) {
        update.needs_review = true; update.review_note = `Deadline changed on the official page: ${s.deadline} → ${deadline}.`;
      }
      // Editor-listed scholarships go live once the official page has given
      // enough to be useful; suggested ones wait for an editor.
      const nr = (update.requirements as string[]).length, nb = (update.benefits as string[]).length;
      const complete = !!update.summary && nr >= 2 && nb >= 2 && nr + nb >= 6;
      if (s.source === 'editor' && complete && !s.is_published && !s.needs_review) update.is_published = true;
      if (!complete) {
        update.review_note = 'The official page gave too little detail: add an extra official page (eligibility, benefits or how to apply).';
        // Too thin to help anyone: keep it off the site until it is fuller.
        if (s.is_published && s.source === 'editor') update.is_published = false;
      }
      if (extraFailed.length) update.review_note = `${update.review_note ? `${update.review_note} ` : ''}Extra page failed: ${extraFailed.join('; ')}`.slice(0, 500);
      await sb.from('scholarships').update(update).eq('id', s.id);
      report[s.slug] = `updated (${status}${deadline ? `, deadline ${deadline}` : ''}${complete ? '' : ', incomplete'})`;
    } catch (e) {
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 200);
      const fails = (String(s.check_error || '').match(/^\[(\d)\]/)?.[1] ? Number(String(s.check_error).match(/^\[(\d)\]/)![1]) : 0) + 1;
      const patch: Record<string, unknown> = { check_error: `[${Math.min(9, fails)}] ${msg}`, last_checked_at: new Date().toISOString() };
      if (fails >= 3 && s.is_published) { patch.is_published = false; patch.needs_review = true; patch.review_note = `Official page failed ${fails} checks in a row (${msg}); hidden until fixed.`; }
      await sb.from('scholarships').update(patch).eq('id', s.id);
      report[s.slug] = `FAILED: ${msg}`;
    }
  }
  return json({ ok: true, checked: Object.keys(report).length, report });
});
