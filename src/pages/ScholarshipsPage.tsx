// /scholarships — the Scholarship Finder. Every listing comes from the
// provider's own website and is re-read every week (scholarship-check), so a
// reader filters by their citizenship, level and destination and gets
// deadlines and requirements straight from source.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Bookmark, BookmarkCheck, GraduationCap, Search, ShieldCheck } from 'lucide-react';
import { Header } from '../components/Header';
import { updateMetaTags } from '../utils/seo';
import {
  COUNTRIES, FUNDING, LEVELS, STATUS, countryName, daysLeft, eligibleFor, fetchPublished, fmtDate,
  loadCountry, loadSaved, storeCountry, storeSaved, type Scholarship,
} from '../utils/scholarships';

const field = 'w-full px-3 py-2.5 border border-gray-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-red-500 focus:border-transparent';

export function ScholarshipsPage() {
  const [all, setAll] = useState<Scholarship[] | null>(null);
  const [country, setCountry] = useState(loadCountry());
  const [level, setLevel] = useState('');
  const [dest, setDest] = useState('');
  const [funding, setFunding] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [savedOnly, setSavedOnly] = useState(false);
  const [q, setQ] = useState('');
  const [saved, setSaved] = useState<string[]>(loadSaved());

  useEffect(() => {
    updateMetaTags({
      title: 'Scholarship Finder: Fully Funded Scholarships for International Students | CelebUD',
      description: 'Find scholarships you can apply for from your country: Chevening, Commonwealth, DAAD, Fulbright, Erasmus Mundus and more, with deadlines and requirements taken from each official website and checked every week.',
      type: 'website',
    });
    fetchPublished().then(setAll);
  }, []);

  const destinations = useMemo(() => [...new Set((all || []).flatMap((s) => s.host_countries))].sort(), [all]);

  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (all || [])
      .filter((s) => !country || eligibleFor(s, country) !== false)
      .filter((s) => !level || s.levels.includes(level))
      .filter((s) => !dest || s.host_countries.includes(dest))
      .filter((s) => !funding || s.funding === funding)
      .filter((s) => !openOnly || s.status === 'open' || s.status === 'upcoming')
      .filter((s) => !savedOnly || saved.includes(s.slug))
      .filter((s) => !words.length || words.every((w) => `${s.name} ${s.provider} ${s.fields || ''} ${s.summary || ''} ${s.host_countries.join(' ')}`.toLowerCase().includes(w)))
      .sort((a, b) => {
        const rank = (s: Scholarship) => (s.status === 'open' ? 0 : s.status === 'upcoming' ? 1 : s.status === 'unverified' ? 2 : 3);
        return rank(a) - rank(b) || (a.deadline || '9999').localeCompare(b.deadline || '9999');
      });
  }, [all, country, level, dest, funding, openOnly, savedOnly, saved, q]);

  const toggleSave = (slug: string) => {
    const next = saved.includes(slug) ? saved.filter((s) => s !== slug) : [...saved, slug];
    setSaved(next); storeSaved(next);
  };
  const pickCountry = (c: string) => { setCountry(c); storeCountry(c); };

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />
      <div className="pt-28 pb-16 max-w-6xl mx-auto px-4 space-y-6">
        <Link to="/" className="inline-flex items-center text-sm text-gray-500 hover:text-gray-700"><ArrowLeft className="w-4 h-4 mr-1" /> CelebUD home</Link>
        <div>
          <p className="text-sm font-bold uppercase tracking-wide text-red-600 flex items-center gap-2"><GraduationCap className="w-4 h-4" /> Scholarship Finder</p>
          <h1 className="text-3xl font-bold text-gray-900 mt-1">Scholarships you can apply for</h1>
          <p className="text-gray-600 mt-2 max-w-3xl">Choose your country and level. Every listing comes from the scholarship's own official website, and we re-check each one every week, so deadlines and requirements stay current. Always confirm on the official page before you apply.</p>
        </div>

        <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-label="Filters">
          <label className="text-sm font-semibold text-gray-800 lg:col-span-2">I am a citizen of
            <select className={field} value={country} onChange={(e) => pickCountry(e.target.value)}>
              <option value="">Any country</option>
              {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold text-gray-800">Level
            <select className={field} value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="">Any level</option>
              {Object.entries(LEVELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold text-gray-800">Study in
            <select className={field} value={dest} onChange={(e) => setDest(e.target.value)}>
              <option value="">Anywhere</option>
              {destinations.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold text-gray-800">Funding
            <select className={field} value={funding} onChange={(e) => setFunding(e.target.value)}>
              <option value="">Any</option>
              {Object.entries(FUNDING).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="relative sm:col-span-2 lg:col-span-3">
            <span className="sr-only">Search</span>
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
            <input className={`${field} pl-9`} placeholder="Search: engineering, public health, Germany…" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-gray-800 lg:col-span-2">
            <label className="flex items-center gap-2"><input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} /> Open or opening soon</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={savedOnly} onChange={(e) => setSavedOnly(e.target.checked)} /> My saved ({saved.length})</label>
          </div>
        </section>

        <p className="text-sm text-gray-600" aria-live="polite">
          {all === null ? 'Loading scholarships…' : `${list.length} scholarship${list.length === 1 ? '' : 's'}${country ? ` open to citizens of ${countryName(country)}, or where the official page does not limit nationality` : ''}.`}
        </p>

        <div className="grid gap-4 md:grid-cols-2">
          {list.map((s) => {
            const el = eligibleFor(s, country);
            const left = daysLeft(s.deadline);
            const st = STATUS[s.status];
            return (
              <article key={s.slug} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 flex flex-col">
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0">
                    <Link to={`/scholarships/${s.slug}`} className="text-lg font-bold text-gray-900 hover:text-red-600">{s.name}</Link>
                    <p className="text-sm text-gray-500">{s.provider}</p>
                  </div>
                  <button type="button" onClick={() => toggleSave(s.slug)} aria-pressed={saved.includes(s.slug)} aria-label={saved.includes(s.slug) ? 'Remove from saved' : 'Save'}
                    className="p-2 rounded-lg hover:bg-gray-100 text-gray-500">
                    {saved.includes(s.slug) ? <BookmarkCheck className="w-5 h-5 text-red-600" /> : <Bookmark className="w-5 h-5" />}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 mt-3 text-xs font-semibold">
                  <span className={`px-2 py-1 rounded-full ${st.tone}`}>{st.label}</span>
                  {s.funding && <span className="px-2 py-1 rounded-full bg-red-50 text-red-700">{FUNDING[s.funding]}</span>}
                  {s.host_countries.map((h) => <span key={h} className="px-2 py-1 rounded-full bg-gray-100 text-gray-700">{h}</span>)}
                  {s.levels.map((l) => <span key={l} className="px-2 py-1 rounded-full bg-gray-100 text-gray-700">{LEVELS[l] || l}</span>)}
                </div>
                {s.summary && <p className="text-sm text-gray-700 mt-3 line-clamp-3">{s.summary}</p>}
                <div className="mt-auto pt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="text-gray-700">
                    {s.deadline ? <>Deadline <strong>{fmtDate(s.deadline)}</strong>{left !== null && left >= 0 && <span className={left <= 21 ? ' text-red-600 font-semibold' : ' text-gray-500'}> · {left} day{left === 1 ? '' : 's'} left</span>}</> : <span className="text-gray-500">{s.deadline_note ? s.deadline_note.slice(0, 80) : 'Deadline: see official page'}</span>}
                  </span>
                  {country && el === null && <span className="text-xs text-amber-700">Check eligibility</span>}
                  {country && el === true && <span className="text-xs text-emerald-700 flex items-center gap-1"><ShieldCheck className="w-3.5 h-3.5" /> Open to {countryName(country)}</span>}
                </div>
              </article>
            );
          })}
        </div>
        {all !== null && list.length === 0 && (
          <div className="bg-white rounded-2xl border border-gray-100 p-8 text-center text-gray-600">No scholarship matches all of those filters. Try "Any level" or "Anywhere".</div>
        )}

        <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6 prose prose-sm max-w-none">
          <h2>How to use the Scholarship Finder</h2>
          <p>Pick the country of your citizenship first: we hide scholarships whose official page says your country cannot apply, and mark the ones where the page does not say. Open a scholarship to see its requirements, the documents it asks for and how to apply, then save it or add its deadline to your calendar with a reminder two weeks before.</p>
          <h2>Avoid scholarship scams</h2>
          <ul>
            <li>Real scholarships never charge an application or "processing" fee to an agent. Apply only through the official link on each page.</li>
            <li>Check the web address: government scholarships use the government's own domain (for example .gov.uk, .gc.ca, .de, .go.jp).</li>
            <li>No one can guarantee you a scholarship. Anyone who offers to, for money, is not genuine.</li>
          </ul>
          <p className="text-xs text-gray-500">Listings are taken from each provider's official website and re-checked weekly. Rules can change between checks: the official page is always the final word.</p>
        </section>
      </div>
    </div>
  );
}
