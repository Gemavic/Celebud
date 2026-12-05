// Newsroom → Scholarships. The checker keeps listings current on its own;
// this tab is where an editor sees what it flagged, approves suggested
// scholarships, adds one from an official link, or re-checks one now.
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { SCHOLARSHIP_COLUMNS, STATUS, fmtDate, type Scholarship } from '../../utils/scholarships';

export function ScholarshipsAdmin() {
  const [rows, setRows] = useState<Scholarship[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [filter, setFilter] = useState<'review' | 'all' | 'hidden'>('review');

  const load = async () => {
    const { data } = await supabase.from('scholarships').select(SCHOLARSHIP_COLUMNS).order('needs_review', { ascending: false }).order('name');
    setRows((data as Scholarship[]) || []);
  };
  useEffect(() => { load(); }, []);

  const call = async (label: string, body: Record<string, unknown>) => {
    setBusy(label); setMsg(null);
    try {
      const { data, error } = await supabase.functions.invoke('scholarship-check', { body });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setMsg(data?.suggested ? `Suggested ${data.suggested.length}: ${data.suggested.join(', ') || 'none new'}. They are hidden until you publish them.` : JSON.stringify(data?.report || data));
      await load();
    } catch (e) { setMsg(`Error: ${e instanceof Error ? e.message : String(e)}`); } finally { setBusy(null); }
  };
  const patch = async (id: string, p: Partial<Scholarship>) => {
    const { error } = await supabase.from('scholarships').update(p as never).eq('id', id);
    if (error) setMsg(`Error: ${error.message}`); else await load();
  };

  const shown = rows.filter((r) => (filter === 'review' ? r.needs_review || !!r.check_error : filter === 'hidden' ? !r.is_published : true));

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-xl border p-4 space-y-3">
        <p className="text-sm text-gray-600">Listings are read from each scholarship's official page every week. Deadline changes, broken pages and suggested new scholarships come here for a look. Only add links on the provider's own website, never a scholarship blog or listing site.</p>
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (url) call('add', { addUrl: url.trim() }).then(() => setUrl('')); }}>
          <input className="flex-1 min-w-[240px] px-3 py-2 border rounded-lg text-sm" placeholder="https://… official scholarship page" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button disabled={!!busy} className="px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold disabled:opacity-50">{busy === 'add' ? 'Reading the page…' : 'Add from official link'}</button>
          <button type="button" disabled={!!busy} onClick={() => call('discover', { discover: true })} className="px-4 py-2 rounded-lg border text-sm font-semibold disabled:opacity-50">{busy === 'discover' ? 'Searching…' : 'Suggest new scholarships'}</button>
        </form>
        {msg && <p className="text-sm text-gray-700 break-words">{msg}</p>}
      </div>

      <div className="flex gap-2 text-sm">
        {(['review', 'hidden', 'all'] as const).map((f) => (
          <button key={f} onClick={() => setFilter(f)} className={`px-3 py-1.5 rounded-full border ${filter === f ? 'bg-gray-900 text-white' : 'bg-white'}`}>
            {f === 'review' ? `Needs a look (${rows.filter((r) => r.needs_review || r.check_error).length})` : f === 'hidden' ? `Hidden (${rows.filter((r) => !r.is_published).length})` : `All (${rows.length})`}
          </button>
        ))}
      </div>

      <div className="space-y-3">
        {shown.map((r) => (
          <div key={r.id} className="bg-white rounded-xl border p-4">
            <div className="flex flex-wrap items-start gap-2 justify-between">
              <div className="min-w-0">
                <a href={`/scholarships/${r.slug}`} target="_blank" rel="noreferrer" className="font-semibold text-gray-900 hover:underline">{r.name}</a>
                <p className="text-xs text-gray-500 break-all">{r.provider} · <a className="underline" href={r.official_url} target="_blank" rel="noreferrer">{r.official_url}</a></p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-xs">
                <span className={`px-2 py-0.5 rounded-full ${STATUS[r.status].tone}`}>{STATUS[r.status].label}</span>
                <span className={`px-2 py-0.5 rounded-full ${r.is_published ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-200 text-gray-700'}`}>{r.is_published ? 'Published' : 'Hidden'}</span>
                {r.source === 'discovered' && <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-800">Suggested</span>}
              </div>
            </div>
            <p className="text-sm text-gray-700 mt-2">{r.deadline ? `Deadline ${fmtDate(r.deadline)}` : r.deadline_note || 'No deadline found yet'} · {r.last_checked_at ? `checked ${fmtDate(r.last_checked_at.slice(0, 10))}` : 'not checked yet'}</p>
            {r.review_note && <p className="text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2 mt-2">{r.review_note}</p>}
            {r.check_error && <p className="text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2 mt-2">Last check failed: {r.check_error.replace(/^\[\d\]\s*/, '')}</p>}
            <div className="flex flex-wrap gap-2 mt-3 text-sm">
              <button disabled={!!busy} onClick={() => call(r.slug, { slug: r.slug, force: true })} className="px-3 py-1.5 rounded-lg border disabled:opacity-50">{busy === r.slug ? 'Checking…' : 'Re-check now'}</button>
              <button onClick={() => patch(r.id, { is_published: !r.is_published, needs_review: false, review_note: null })} className="px-3 py-1.5 rounded-lg border">{r.is_published ? 'Hide' : 'Publish'}</button>
              {r.needs_review && <button onClick={() => patch(r.id, { needs_review: false, review_note: null })} className="px-3 py-1.5 rounded-lg border">Looks right</button>}
              <button onClick={() => { const v = window.prompt('Extra official pages to read (eligibility, how to apply), separated by spaces', (r.extra_urls || []).join(' ')); if (v !== null) patch(r.id, { extra_urls: v.split(/\s+/).filter((x) => /^https:\/\//.test(x)).slice(0, 2) }); }} className="px-3 py-1.5 rounded-lg border">Extra pages ({(r.extra_urls || []).length})</button>
            </div>
          </div>
        ))}
        {!shown.length && <p className="text-sm text-gray-500">Nothing needs a look.</p>}
      </div>
    </div>
  );
}
