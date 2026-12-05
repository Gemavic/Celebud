// /move-to-canada — a working toolkit for readers planning Express Entry:
// a CRS score estimate, how that score compares with the latest real draws
// (IRCC data, updated daily), and the proof-of-funds amounts converted into
// the reader's own currency, both ways. Everything is calculated in the browser;
// nothing the reader types is saved.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Calculator, CheckCircle2, Plane, Wallet, XCircle } from 'lucide-react';
import { Header } from '../components/Header';
import { supabase } from '../lib/supabase';
import { updateMetaTags } from '../utils/seo';
import { calculateCrs, celpipToClb, ieltsToClb, EDU_LABELS, type Abilities, type Edu } from '../utils/crs';
import { COUNTRY_CURRENCY, currencyName, money } from '../utils/currencies';
import { COUNTRIES, loadCountry, storeCountry } from '../utils/scholarships';

type Test = 'ielts' | 'celpip' | 'clb';
interface Draw { observed_on: string; value: number; label: string; extra: number | null; note: string | null }
interface Fund { label: string; value: number; observed_on: string }
interface Fx { code: string; per_cad: number; source: string; source_url: string | null; as_of: string }

const ABILITIES = ['Speaking', 'Listening', 'Reading', 'Writing'] as const;
const field = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-red-500 focus:border-transparent';
const cad = (v: number) => `C$${v.toLocaleString('en-CA')}`;
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

function toClb(test: Test, s: number[]): Abilities {
  if (test === 'ielts') return ieltsToClb(s[0], s[1], s[2], s[3]);
  if (test === 'celpip') return celpipToClb(s[0], s[1], s[2], s[3]);
  return s.map((v) => Math.max(0, Math.min(10, Math.floor(v)))) as Abilities;
}

function ScoreInputs({ test, setTest, scores, setScores, title }: {
  test: Test; setTest: (t: Test) => void; scores: number[]; setScores: (s: number[]) => void; title: string;
}) {
  const step = test === 'ielts' ? 0.5 : 1;
  const max = test === 'ielts' ? 9 : test === 'celpip' ? 12 : 12;
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold text-gray-800">{title}</legend>
      <select className={field} value={test} onChange={(e) => setTest(e.target.value as Test)}>
        <option value="ielts">IELTS General Training (band scores)</option>
        <option value="celpip">CELPIP-General (scores)</option>
        <option value="clb">I know my CLB levels</option>
      </select>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {ABILITIES.map((a, i) => (
          <label key={a} className="text-xs text-gray-600">{a}
            <input type="number" inputMode="decimal" min={0} max={max} step={step} className={field} value={scores[i]}
              onChange={(e) => { const n = [...scores]; n[i] = Number(e.target.value) || 0; setScores(n); }} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function MoveToCanadaPage() {
  // Calculator state
  const [age, setAge] = useState(29);
  const [hasSpouse, setHasSpouse] = useState(false);
  const [education, setEducation] = useState<Edu>('bachelors');
  const [test, setTest] = useState<Test>('ielts');
  const [scores, setScores] = useState<number[]>([7, 8, 7, 7]);
  const [frenchOn, setFrenchOn] = useState(false);
  const [french, setFrench] = useState<number[]>([7, 7, 7, 7]);
  const [cdnWork, setCdnWork] = useState(0);
  const [foreignWork, setForeignWork] = useState(3);
  const [cert, setCert] = useState(false);
  const [cdnEdu, setCdnEdu] = useState<'none' | 'short' | 'long'>('none');
  const [sibling, setSibling] = useState(false);
  const [pnp, setPnp] = useState(false);
  const [spEdu, setSpEdu] = useState<Edu>('bachelors');
  const [spTest, setSpTest] = useState<Test>('ielts');
  const [spScores, setSpScores] = useState<number[]>([0, 0, 0, 0]);
  const [spWork, setSpWork] = useState(0);

  // Live data
  const [draws, setDraws] = useState<Draw[]>([]);
  const [funds, setFunds] = useState<Fund[]>([]);
  const [rates, setRates] = useState<Record<string, Fx>>({});
  // The reader's country (shared with the Scholarship Finder); naira first.
  const [country, setCountry] = useState(loadCountry() || 'NG');
  const [family, setFamily] = useState(1);
  const [savings, setSavings] = useState('');

  useEffect(() => {
    updateMetaTags({
      title: 'Move to Canada Toolkit: CRS Calculator, Latest Express Entry Draws & Proof of Funds in Your Currency | CelebUD',
      description: 'Estimate your Express Entry CRS score, compare it with the latest real draws from IRCC, and see the proof of funds you need in your own currency at today\'s rate.',
      type: 'website',
    });
    (async () => {
      const [d, f, r] = await Promise.all([
        supabase.from('tracker_entries').select('observed_on, value, label, extra, note').eq('tracker', 'express-entry').order('observed_on', { ascending: false }).limit(12),
        supabase.from('tracker_entries').select('label, value, observed_on').eq('tracker', 'proof-of-funds').order('observed_on', { ascending: false }).limit(20),
        supabase.from('fx_rates').select('code, per_cad, source, source_url, as_of'),
      ]);
      setDraws((d.data as Draw[]) || []);
      const all = (f.data as Fund[]) || [];
      const latestDay = all[0]?.observed_on;
      const sorted = all.filter((x) => x.observed_on === latestDay).sort((a, b) => (/additional/i.test(a.label) ? 1 : 0) - (/additional/i.test(b.label) ? 1 : 0) || Number(a.value) - Number(b.value));
      setFunds(sorted);
      setRates(Object.fromEntries(((r.data as Fx[]) || []).map((x) => [x.code, { ...x, per_cad: Number(x.per_cad) }])));
    })();
  }, []);

  const englishClb = useMemo(() => toClb(test, scores), [test, scores]);
  const frenchClb = useMemo(() => (frenchOn ? toClb('clb', french) : null), [frenchOn, french]);
  const spouseClb = useMemo(() => (spScores.some((s) => s > 0) ? toClb(spTest, spScores) : null), [spTest, spScores]);

  const result = useMemo(() => calculateCrs({
    age, hasSpouse, education,
    firstLang: englishClb, secondLang: frenchClb,
    canadianWorkYears: cdnWork, foreignWorkYears: foreignWork, certificateOfQualification: cert,
    spouseEducation: spEdu, spouseLang: spouseClb, spouseCanadianWorkYears: spWork,
    pnp, sibling, canadianEducation: cdnEdu, french: frenchClb, english: englishClb,
  }), [age, hasSpouse, education, englishClb, frenchClb, cdnWork, foreignWork, cert, spEdu, spouseClb, spWork, pnp, sibling, cdnEdu]);

  const cur = COUNTRY_CURRENCY[country] || 'USD';
  const fx = rates[cur] || null;
  const pickCountry = (c: string) => { setCountry(c); storeCountry(c); };
  const perPerson = funds.filter((f) => !/additional/i.test(f.label));
  const extraPerson = funds.find((f) => /additional/i.test(f.label));
  const required = family <= perPerson.length ? Number(perPerson[family - 1]?.value || 0)
    : Number(perPerson[perPerson.length - 1]?.value || 0) + (family - perPerson.length) * Number(extraPerson?.value || 0);
  const savingsNum = Number(String(savings).replace(/[^0-9.]/g, '')) || 0;
  const savingsCad = fx ? savingsNum / fx.per_cad : 0;

  const num = (set: (n: number) => void) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set(Number(e.target.value) || 0);

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />
      <div className="pt-28 pb-16 max-w-5xl mx-auto px-4 space-y-6">
        <Link to="/" className="inline-flex items-center text-sm text-gray-500 hover:text-gray-700"><ArrowLeft className="w-4 h-4 mr-1" /> CelebUD home</Link>
        <div>
          <p className="text-sm font-bold uppercase tracking-wide text-red-600 flex items-center gap-2"><Plane className="w-4 h-4" /> Move to Canada toolkit</p>
          <h1 className="text-3xl font-bold text-gray-900 mt-1">Where do you stand for Express Entry?</h1>
          <p className="text-gray-600 mt-2 max-w-3xl">For applicants from every country. Estimate your CRS score, see how it compares with the draws IRCC has actually held, and work out the settlement funds you need in your own currency. Draws, rates and fund amounts update daily from IRCC, the Bank of Canada and central banks. Nothing you type here is saved.</p>
        </div>

        <div className="grid lg:grid-cols-5 gap-6 items-start">
          {/* Calculator */}
          <section className="lg:col-span-3 bg-white rounded-2xl border border-gray-100 shadow-sm p-6 space-y-5" aria-labelledby="crs-h">
            <h2 id="crs-h" className="text-xl font-bold text-gray-900 flex items-center gap-2"><Calculator className="w-5 h-5 text-red-600" /> CRS score calculator</h2>
            <div className="grid sm:grid-cols-2 gap-4">
              <label className="text-sm font-semibold text-gray-800">Your age
                <input type="number" min={17} max={60} className={field} value={age} onChange={num(setAge)} />
              </label>
              <label className="text-sm font-semibold text-gray-800">Spouse or partner coming with you?
                <select className={field} value={hasSpouse ? 'y' : 'n'} onChange={(e) => setHasSpouse(e.target.value === 'y')}>
                  <option value="n">No (single, or partner is a Canadian citizen/PR)</option>
                  <option value="y">Yes</option>
                </select>
              </label>
            </div>
            <label className="block text-sm font-semibold text-gray-800">Highest education (with an ECA if from outside Canada)
              <select className={field} value={education} onChange={(e) => setEducation(e.target.value as Edu)}>
                {Object.entries(EDU_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <ScoreInputs title="English test" test={test} setTest={setTest} scores={scores} setScores={setScores} />
            <p className="text-xs text-gray-500 -mt-3">Your CLB levels: {englishClb.map((c, i) => `${ABILITIES[i]} ${c || 'below 4'}`).join(' · ')}</p>
            <label className="flex items-center gap-2 text-sm text-gray-800"><input type="checkbox" checked={frenchOn} onChange={(e) => setFrenchOn(e.target.checked)} /> I have a French test (TEF/TCF Canada)</label>
            {frenchOn && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {ABILITIES.map((a, i) => (
                  <label key={a} className="text-xs text-gray-600">{a} (NCLC)
                    <input type="number" min={0} max={12} className={field} value={french[i]} onChange={(e) => { const n = [...french]; n[i] = Number(e.target.value) || 0; setFrench(n); }} />
                  </label>
                ))}
              </div>
            )}
            <div className="grid sm:grid-cols-2 gap-4">
              <label className="text-sm font-semibold text-gray-800">Skilled work in Canada (years)
                <select className={field} value={cdnWork} onChange={num(setCdnWork)}>{[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 5 ? '5 or more' : n}</option>)}</select>
              </label>
              <label className="text-sm font-semibold text-gray-800">Skilled work outside Canada (years)
                <select className={field} value={foreignWork} onChange={num(setForeignWork)}>{[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n === 3 ? '3 or more' : n}</option>)}</select>
              </label>
              <label className="text-sm font-semibold text-gray-800">Study in Canada
                <select className={field} value={cdnEdu} onChange={(e) => setCdnEdu(e.target.value as 'none' | 'short' | 'long')}>
                  <option value="none">None</option><option value="short">1–2 year credential</option><option value="long">3+ years, master's or PhD</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-gray-800">
              <label className="flex items-center gap-2"><input type="checkbox" checked={sibling} onChange={(e) => setSibling(e.target.checked)} /> Brother or sister in Canada (citizen/PR)</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={cert} onChange={(e) => setCert(e.target.checked)} /> Canadian trade certificate of qualification</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={pnp} onChange={(e) => setPnp(e.target.checked)} /> Provincial nomination</label>
            </div>
            {hasSpouse && (
              <div className="border-t pt-4 space-y-4">
                <h3 className="font-semibold text-gray-900">Your spouse or partner</h3>
                <label className="block text-sm font-semibold text-gray-800">Their highest education
                  <select className={field} value={spEdu} onChange={(e) => setSpEdu(e.target.value as Edu)}>
                    {Object.entries(EDU_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <ScoreInputs title="Their English test (leave at 0 if none)" test={spTest} setTest={setSpTest} scores={spScores} setScores={setSpScores} />
                <label className="block text-sm font-semibold text-gray-800">Their skilled work in Canada (years)
                  <select className={field} value={spWork} onChange={num(setSpWork)}>{[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 5 ? '5 or more' : n}</option>)}</select>
                </label>
              </div>
            )}
          </section>

          {/* Result + draws */}
          <aside className="lg:col-span-2 space-y-6 lg:sticky lg:top-28">
            <section className="bg-gray-900 text-white rounded-2xl p-6" aria-live="polite">
              <p className="text-sm text-gray-300">Your estimated CRS score</p>
              <p className="text-5xl font-bold mt-1">{result.total}</p>
              <ul className="mt-4 space-y-1 text-sm text-gray-300">
                {result.lines.map((l) => <li key={l.label} className="flex justify-between gap-4"><span>{l.label}</span><span className="font-semibold text-white">{l.points}</span></li>)}
              </ul>
              <p className="text-xs text-gray-400 mt-4">An estimate from IRCC's published points grid. Job-offer points were removed in March 2025 and are not counted. Check with <a className="underline" href="https://ircc.canada.ca/english/immigrate/skilled/crs-tool.asp" target="_blank" rel="noopener noreferrer">IRCC's own tool</a> before you rely on it.</p>
            </section>

            {draws.length > 0 && (
              <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
                <h2 className="text-lg font-bold text-gray-900">Your score against recent draws</h2>
                <p className="text-xs text-gray-500 mt-1">Minimum score invited in each round, from IRCC. Category draws (French, healthcare, trades and others) only invite people who meet that category's rules.</p>
                <ul className="mt-3 divide-y">
                  {draws.map((d) => {
                    const ok = result.total >= Number(d.value);
                    return (
                      <li key={`${d.observed_on}-${d.label}`} className="py-2 flex items-start gap-3 text-sm">
                        {ok ? <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 flex-shrink-0" /> : <XCircle className="w-4 h-4 text-gray-300 mt-0.5 flex-shrink-0" />}
                        <span className="flex-1 min-w-0"><span className="font-medium text-gray-900">{d.label}</span><span className="block text-xs text-gray-500">{day(d.observed_on)}{d.extra ? ` · ${Number(d.extra).toLocaleString()} invited` : ''}</span></span>
                        <span className="font-bold text-gray-900">{Number(d.value)}</span>
                      </li>
                    );
                  })}
                </ul>
                <Link to="/trackers" className="text-sm font-semibold text-red-600 hover:underline mt-2 inline-block">Every draw and the trend →</Link>
              </section>
            )}
          </aside>
        </div>

        {funds.length > 0 && (
          <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6" aria-labelledby="pof-h">
            <h2 id="pof-h" className="text-xl font-bold text-gray-900 flex items-center gap-2"><Wallet className="w-5 h-5 text-emerald-600" /> Proof of funds, in your currency</h2>
            <p className="text-sm text-gray-600 mt-1">
              The settlement funds IRCC asks Federal Skilled Worker and Federal Skilled Trades applicants to show. You don't need them if you're applying under the Canadian Experience Class, or if you're authorised to work in Canada and have a valid job offer.
            </p>
            <div className="grid sm:grid-cols-3 gap-3 mt-4">
              <label className="text-sm font-semibold text-gray-800">I'm moving from
                <select className={field} value={country} onChange={(e) => pickCountry(e.target.value)}>
                  {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select>
              </label>
              <label className="text-sm font-semibold text-gray-800">Family members moving (including you)
                <select className={field} value={family} onChange={(e) => setFamily(Number(e.target.value))}>{Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}</select>
              </label>
              <label className="text-sm font-semibold text-gray-800">My savings, in {cur}
                <input inputMode="decimal" className={field} placeholder={fx ? `e.g. ${Math.round(required * fx.per_cad).toLocaleString('en')}` : ''} value={savings} onChange={(e) => setSavings(e.target.value)} />
              </label>
            </div>
            {fx ? (
              <div className="mt-4 rounded-xl bg-gray-50 p-4 text-sm text-gray-800">
                <p>You need <strong>{cad(required)}</strong>, about <strong>{money(required * fx.per_cad, cur)}</strong> ({currencyName(cur)}) for {family} {family === 1 ? 'person' : 'people'}.</p>
                {savingsNum > 0 && (
                  <p className="mt-1">Your savings are worth about <strong>{cad(Math.round(savingsCad))}</strong>.{' '}
                    {savingsCad >= required ? <span className="text-emerald-700 font-semibold">That meets the requirement.</span>
                      : <span className="text-red-700 font-semibold">You are short by about {cad(Math.round(required - savingsCad))} ({money((required - savingsCad) * fx.per_cad, cur)}).</span>}
                  </p>
                )}
                <p className="text-xs text-gray-500 mt-2">Rate: 1 C$ = {fx.per_cad.toLocaleString('en', { maximumFractionDigits: fx.per_cad < 10 ? 4 : 2 })} {cur}, {fx.source}, {day(fx.as_of)}. IRCC judges the funds in Canadian dollars, so keep a margin in case your currency moves.</p>
              </div>
            ) : <p className="text-sm text-gray-500 mt-4">No exchange rate for {cur} today. The amounts in Canadian dollars are below.</p>}
            <div className="overflow-x-auto mt-4">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-500 border-b"><th className="py-2 pr-4">Family size</th><th className="py-2 pr-4">Funds required (C$)</th>{fx && cur !== 'CAD' && <th className="py-2">In {cur} today</th>}</tr></thead>
                <tbody>
                  {funds.map((f) => (
                    <tr key={f.label} className="border-b last:border-0">
                      <td className="py-2 pr-4">{f.label}</td>
                      <td className="py-2 pr-4 font-semibold">{cad(Number(f.value))}</td>
                      {fx && cur !== 'CAD' && <td className="py-2 font-semibold">{money(Number(f.value) * fx.per_cad, cur)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-gray-500 mt-3">IRCC updates these amounts each year. Source: <a className="underline" href="https://www.canada.ca/en/immigration-refugees-citizenship/services/immigrate-canada/express-entry/documents/proof-funds.html" target="_blank" rel="noopener noreferrer">IRCC proof of funds</a>. Banks and transfer services convert at their own rates, usually worse than these.</p>
          </section>
        )}

        <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6 prose prose-sm max-w-none">
          <h2>How the CRS score works</h2>
          <p>Express Entry ranks every candidate in the pool out of 1,200 points. Up to 600 come from you: your age (the most points between 20 and 29), your education, your English or French test, and your work experience in and outside Canada. A further 100 come from combinations of these, such as a strong language score together with a degree, called skill transferability. The last 600 are additional points, and a provincial nomination alone is worth all 600.</p>
          <p>IRCC holds draws every few weeks and invites everyone above a cut-off score. General and Canadian Experience Class draws are open to anyone who qualifies for the programme; category draws are for people with French skills or recent experience in a listed occupation, and their cut-offs are often much lower.</p>
          <h2>The quickest ways to raise your score</h2>
          <ul>
            <li><strong>Retake the language test.</strong> Moving every ability from CLB 8 to CLB 9 adds up to 32 core points and can double your skill-transferability points.</li>
            <li><strong>Learn French.</strong> NCLC 7 in all four abilities is worth up to 50 extra points and opens the French-language draws.</li>
            <li><strong>Get your education assessed.</strong> Each credential you claim needs an Educational Credential Assessment (ECA); a second credential can move you up a level.</li>
            <li><strong>Look at provincial programmes.</strong> A nomination adds 600 points, which in practice guarantees an invitation.</li>
          </ul>
          <p className="text-xs text-gray-500">This toolkit is general information, not immigration advice. Rules change; always check IRCC, and use a licensed consultant (RCIC) or lawyer if you pay anyone for help.</p>
        </section>
      </div>
    </div>
  );
}
