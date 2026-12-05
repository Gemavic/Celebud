// Shared by the Scholarship Finder, the scholarship pages and the newsroom tab.
import { supabase } from '../lib/supabase';

export interface Scholarship {
  id: string; slug: string; name: string; provider: string; official_url: string; extra_urls: string[];
  host_countries: string[]; levels: string[]; funding: 'full' | 'partial' | 'varies' | null;
  summary: string | null; eligibility_scope: 'all' | 'list' | 'unclear' | null; eligible_countries: string[];
  eligibility_note: string | null; fields: string | null; benefits: string[]; requirements: string[]; documents: string[];
  how_to_apply: string | null; opens_on: string | null; deadline: string | null; deadline_note: string | null;
  status: 'open' | 'upcoming' | 'closed' | 'unverified'; last_checked_at: string | null; last_changed_at: string | null;
  check_error: string | null; needs_review: boolean; review_note: string | null; is_published: boolean; source: string;
}

export const LEVELS: Record<string, string> = { bachelor: "Bachelor's", master: "Master's", phd: 'PhD', postdoc: 'Postdoctoral', short: 'Short course / fellowship' };
export const FUNDING: Record<string, string> = { full: 'Fully funded', partial: 'Partly funded', varies: 'Funding varies' };
export const STATUS: Record<string, { label: string; tone: string }> = {
  open: { label: 'Open now', tone: 'bg-emerald-100 text-emerald-800' },
  upcoming: { label: 'Opening soon', tone: 'bg-blue-100 text-blue-800' },
  closed: { label: 'Closed for this round', tone: 'bg-gray-100 text-gray-600' },
  unverified: { label: 'Check dates', tone: 'bg-amber-100 text-amber-800' },
};

const CODES = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
let names: Intl.DisplayNames | null = null;
try { names = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { names = null; }
export const countryName = (code: string) => (names?.of(code) || code);
export const COUNTRIES = CODES.map((c) => ({ code: c, name: countryName(c) })).sort((a, b) => a.name.localeCompare(b.name));

/** Can a citizen of `code` apply? true / false / null when the official page is not clear. */
export function eligibleFor(s: Scholarship, code: string): boolean | null {
  if (!code) return null;
  if (s.eligibility_scope === 'all') return true;
  if (s.eligibility_scope === 'list' && s.eligible_countries.length) return s.eligible_countries.includes(code);
  return null;
}

export const fmtDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
export function daysLeft(d: string | null) {
  if (!d) return null;
  const ms = new Date(`${d}T23:59:59`).getTime() - Date.now();
  return Math.ceil(ms / 86400000);
}

/** A calendar file with the deadline and a reminder two weeks before. */
export function icsFor(s: Scholarship) {
  if (!s.deadline) return null;
  const d = s.deadline.replace(/-/g, '');
  const esc = (t: string) => t.replace(/[\\;,]/g, (m) => '\\' + m).replace(/\n/g, '\\n');
  const body = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CelebUD//Scholarship Finder//EN', 'BEGIN:VEVENT',
    `UID:${s.slug}-${d}@celebud.com`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART;VALUE=DATE:${d}`, `SUMMARY:${esc(`Deadline: ${s.name}`)}`,
    `DESCRIPTION:${esc(`Check the exact time and time zone on the official page: ${s.official_url}`)}`, `URL:${s.official_url}`,
    'BEGIN:VALARM', 'TRIGGER:-P14D', 'ACTION:DISPLAY', `DESCRIPTION:${esc(`2 weeks to the ${s.name} deadline`)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(body)}`;
}

// Saved scholarships and the reader's country live in this browser only.
const SAVED = 'celebud.savedScholarships';
const COUNTRY = 'celebud.scholarshipCountry';
export const loadSaved = (): string[] => { try { return JSON.parse(localStorage.getItem(SAVED) || '[]'); } catch { return []; } };
export const storeSaved = (s: string[]) => { try { localStorage.setItem(SAVED, JSON.stringify(s)); } catch { /* private mode */ } };
export const loadCountry = () => { try { return localStorage.getItem(COUNTRY) || ''; } catch { return ''; } };
export const storeCountry = (c: string) => { try { localStorage.setItem(COUNTRY, c); } catch { /* private mode */ } };

export const SCHOLARSHIP_COLUMNS = 'id, slug, name, provider, official_url, extra_urls, host_countries, levels, funding, summary, eligibility_scope, eligible_countries, eligibility_note, fields, benefits, requirements, documents, how_to_apply, opens_on, deadline, deadline_note, status, last_checked_at, last_changed_at, check_error, needs_review, review_note, is_published, source';
export async function fetchPublished() {
  const { data } = await supabase.from('scholarships').select(SCHOLARSHIP_COLUMNS).eq('is_published', true).order('deadline', { ascending: true, nullsFirst: false });
  return (data as Scholarship[]) || [];
}
