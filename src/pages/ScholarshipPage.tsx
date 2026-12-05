// /scholarships/:slug — one scholarship, as its official page describes it.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Bookmark, BookmarkCheck, CalendarPlus, ExternalLink, GraduationCap, Share2 } from 'lucide-react';
import { Header } from '../components/Header';
import { supabase } from '../lib/supabase';
import { updateMetaTags } from '../utils/seo';
import {
  FUNDING, LEVELS, SCHOLARSHIP_COLUMNS, STATUS, countryName, daysLeft, eligibleFor, fmtDate, icsFor,
  loadCountry, loadSaved, storeSaved, type Scholarship,
} from '../utils/scholarships';

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <section>
      <h2 className="text-lg font-bold text-gray-900">{title}</h2>
      <ul className="list-disc pl-5 mt-2 space-y-1 text-gray-700">{items.map((i) => <li key={i}>{i}</li>)}</ul>
    </section>
  );
}

export function ScholarshipPage() {
  const { slug } = useParams();
  const [s, setS] = useState<Scholarship | null | undefined>(undefined);
  const [saved, setSaved] = useState<string[]>(loadSaved());
  const country = loadCountry();

  useEffect(() => {
    (async () => {
      const { data } = await supabase.from('scholarships').select(SCHOLARSHIP_COLUMNS).eq('slug', slug || '').eq('is_published', true).maybeSingle();
      const row = (data as unknown as Scholarship | null) || null;
      setS(row);
      if (row) updateMetaTags({
        title: `${row.name}: Eligibility, Requirements & Deadline | CelebUD Scholarship Finder`,
        description: (row.summary || `${row.name} from ${row.provider}.`).slice(0, 155),
        type: 'article',
      });
    })();
  }, [slug]);

  if (s === undefined) return <div className="min-h-screen bg-gray-50"><Header /><p className="pt-32 text-center text-gray-500">Loading…</p></div>;
  if (s === null) return (
    <div className="min-h-screen bg-gray-50"><Header />
      <div className="pt-32 max-w-xl mx-auto px-4 text-center">
        <h1 className="text-2xl font-bold">Scholarship not found</h1>
        <p className="text-gray-600 mt-2">It may have been removed while we re-check its official page.</p>
        <Link to="/scholarships" className="text-red-600 font-semibold mt-4 inline-block">Back to the Scholarship Finder</Link>
      </div>
    </div>
  );

  const el = eligibleFor(s, country);
  const left = daysLeft(s.deadline);
  const ics = icsFor(s);
  const isSaved = saved.includes(s.slug);
  const toggle = () => { const n = isSaved ? saved.filter((x) => x !== s.slug) : [...saved, s.slug]; setSaved(n); storeSaved(n); };
  const shareText = `${s.name}${s.deadline ? ` (deadline ${fmtDate(s.deadline)})` : ''}: requirements and how to apply ${window.location.origin}/scholarships/${s.slug}`;

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />
      <div className="pt-28 pb-16 max-w-4xl mx-auto px-4 space-y-6">
        <Link to="/scholarships" className="inline-flex items-center text-sm text-gray-500 hover:text-gray-700"><ArrowLeft className="w-4 h-4 mr-1" /> Scholarship Finder</Link>
        <header className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
          <p className="text-sm font-bold uppercase tracking-wide text-red-600 flex items-center gap-2"><GraduationCap className="w-4 h-4" /> {s.provider}</p>
          <h1 className="text-3xl font-bold text-gray-900 mt-1">{s.name}</h1>
          <div className="flex flex-wrap gap-1.5 mt-3 text-xs font-semibold">
            <span className={`px-2 py-1 rounded-full ${STATUS[s.status].tone}`}>{STATUS[s.status].label}</span>
            {s.funding && <span className="px-2 py-1 rounded-full bg-red-50 text-red-700">{FUNDING[s.funding]}</span>}
            {s.host_countries.map((h) => <span key={h} className="px-2 py-1 rounded-full bg-gray-100 text-gray-700">Study in {h}</span>)}
            {s.levels.map((l) => <span key={l} className="px-2 py-1 rounded-full bg-gray-100 text-gray-700">{LEVELS[l] || l}</span>)}
          </div>
          {s.summary && <p className="text-gray-700 mt-4 text-lg leading-relaxed">{s.summary}</p>}
          <dl className="grid sm:grid-cols-3 gap-3 mt-5 text-sm">
            <div className="bg-gray-50 rounded-xl p-3"><dt className="text-gray-500">Deadline</dt><dd className="font-semibold text-gray-900">{s.deadline ? fmtDate(s.deadline) : 'See official page'}{left !== null && left >= 0 && <span className="block text-xs text-red-600">{left} day{left === 1 ? '' : 's'} left</span>}</dd></div>
            <div className="bg-gray-50 rounded-xl p-3"><dt className="text-gray-500">Applications open</dt><dd className="font-semibold text-gray-900">{s.opens_on ? fmtDate(s.opens_on) : '—'}</dd></div>
            <div className="bg-gray-50 rounded-xl p-3"><dt className="text-gray-500">{country ? `Citizens of ${countryName(country)}` : 'Who can apply'}</dt><dd className="font-semibold text-gray-900">{country ? (el === true ? 'Can apply' : el === false ? 'Not eligible' : 'Check the official page') : (s.eligibility_scope === 'all' ? 'Any nationality' : 'Selected countries')}</dd></div>
          </dl>
          {s.deadline_note && <p className="text-sm text-gray-600 mt-3">{s.deadline_note}</p>}
          <div className="flex flex-wrap gap-2 mt-5">
            <a href={s.official_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 bg-red-600 text-white font-semibold px-4 py-2.5 rounded-lg hover:bg-red-700">Apply on the official site <ExternalLink className="w-4 h-4" /></a>
            <button type="button" onClick={toggle} className="inline-flex items-center gap-2 border border-gray-300 font-semibold px-4 py-2.5 rounded-lg hover:bg-gray-50">{isSaved ? <BookmarkCheck className="w-4 h-4 text-red-600" /> : <Bookmark className="w-4 h-4" />} {isSaved ? 'Saved' : 'Save'}</button>
            {ics && <a href={ics} download={`${s.slug}-deadline.ics`} className="inline-flex items-center gap-2 border border-gray-300 font-semibold px-4 py-2.5 rounded-lg hover:bg-gray-50"><CalendarPlus className="w-4 h-4" /> Add deadline to calendar</a>}
            <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 border border-gray-300 font-semibold px-4 py-2.5 rounded-lg hover:bg-gray-50"><Share2 className="w-4 h-4" /> Share on WhatsApp</a>
          </div>
        </header>

        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6 space-y-6">
          {s.eligibility_note && (
            <section>
              <h2 className="text-lg font-bold text-gray-900">Who can apply</h2>
              <p className="text-gray-700 mt-2">{s.eligibility_note}</p>
              {s.eligibility_scope === 'list' && s.eligible_countries.length > 0 && s.eligible_countries.length <= 80 && (
                <p className="text-sm text-gray-600 mt-2">Eligible countries: {s.eligible_countries.map(countryName).sort().join(', ')}.</p>
              )}
            </section>
          )}
          <List title="What it covers" items={s.benefits} />
          <List title="Requirements" items={s.requirements} />
          <List title="Documents you will need" items={s.documents} />
          {s.fields && <section><h2 className="text-lg font-bold text-gray-900">Subjects</h2><p className="text-gray-700 mt-2">{s.fields}</p></section>}
          {s.how_to_apply && <section><h2 className="text-lg font-bold text-gray-900">How to apply</h2><p className="text-gray-700 mt-2 whitespace-pre-line">{s.how_to_apply}</p></section>}
          <p className="text-xs text-gray-500 border-t pt-4">
            Source: <a className="underline" href={s.official_url} target="_blank" rel="noopener noreferrer">{new URL(s.official_url).hostname.replace(/^www\./, '')}</a>
            {s.last_checked_at && <> · Checked against the official page on {fmtDate(s.last_checked_at.slice(0, 10))}</>}.
            Details can change between checks: the official page is the final word. CelebUD is not connected to this scholarship and never charges fees.
          </p>
        </div>
      </div>
    </div>
  );
}
