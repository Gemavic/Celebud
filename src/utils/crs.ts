// Comprehensive Ranking System (CRS) score for Canada's Express Entry,
// following IRCC's published points grid ("Comprehensive Ranking System
// (CRS) criteria – Express Entry"). Job-offer points are not included: IRCC
// removed them from 25 March 2025. This is an estimate for planning; IRCC's
// own tool and profile are what count.

export type Edu = 'none' | 'secondary' | 'one_year' | 'two_year' | 'bachelors' | 'two_or_more' | 'masters' | 'phd';
export type Abilities = [number, number, number, number]; // speaking, listening, reading, writing (CLB)

export interface CrsInput {
  age: number;
  hasSpouse: boolean; // spouse or common-law partner coming to Canada (and not a Canadian citizen/PR)
  education: Edu;
  firstLang: Abilities; // CLB, main official language
  secondLang: Abilities | null; // CLB/NCLC, other official language
  canadianWorkYears: number;
  foreignWorkYears: number;
  certificateOfQualification: boolean;
  spouseEducation: Edu;
  spouseLang: Abilities | null;
  spouseCanadianWorkYears: number;
  pnp: boolean;
  sibling: boolean;
  canadianEducation: 'none' | 'short' | 'long'; // 1–2 years / 3+ years or master's/PhD
  french: Abilities | null; // NCLC in French
  english: Abilities | null; // CLB in English
}

export const EDU_LABELS: Record<Edu, string> = {
  none: 'Less than secondary (high) school',
  secondary: 'Secondary diploma (high school)',
  one_year: 'One-year programme at a university, college or institute',
  two_year: 'Two-year programme',
  bachelors: "Bachelor's degree, or a three-year-plus programme",
  two_or_more: 'Two or more credentials, one of them three years or longer',
  masters: "Master's degree, or professional degree (medicine, law, pharmacy…)",
  phd: 'Doctorate (PhD)',
};

const AGE_SINGLE: Record<number, number> = { 18: 99, 19: 105, 30: 105, 31: 99, 32: 94, 33: 88, 34: 83, 35: 77, 36: 72, 37: 66, 38: 61, 39: 55, 40: 50, 41: 39, 42: 28, 43: 17, 44: 6 };
const AGE_SPOUSE: Record<number, number> = { 18: 90, 19: 95, 30: 95, 31: 90, 32: 85, 33: 80, 34: 75, 35: 70, 36: 65, 37: 60, 38: 55, 39: 50, 40: 45, 41: 35, 42: 25, 43: 15, 44: 5 };
const agePoints = (age: number, spouse: boolean) => {
  if (age < 18 || age >= 45) return 0;
  if (age >= 20 && age <= 29) return spouse ? 100 : 110;
  return (spouse ? AGE_SPOUSE : AGE_SINGLE)[age] ?? 0;
};

const EDU_CORE: Record<Edu, [number, number]> = {
  none: [0, 0], secondary: [30, 28], one_year: [90, 84], two_year: [98, 91], bachelors: [120, 112],
  two_or_more: [128, 119], masters: [135, 126], phd: [150, 140],
};
const EDU_SPOUSE: Record<Edu, number> = { none: 0, secondary: 2, one_year: 6, two_year: 7, bachelors: 8, two_or_more: 9, masters: 10, phd: 10 };

const firstLangPer = (clb: number, spouse: boolean) =>
  clb >= 10 ? (spouse ? 32 : 34) : clb === 9 ? (spouse ? 29 : 31) : clb === 8 ? (spouse ? 22 : 23)
    : clb === 7 ? (spouse ? 16 : 17) : clb === 6 ? (spouse ? 8 : 9) : clb >= 4 ? 6 : 0;
const secondLangPer = (clb: number) => (clb >= 9 ? 6 : clb >= 7 ? 3 : clb >= 5 ? 1 : 0);
const spouseLangPer = (clb: number) => (clb >= 9 ? 5 : clb >= 7 ? 3 : clb >= 5 ? 1 : 0);

const CDN_WORK: [number, number][] = [[0, 0], [40, 35], [53, 46], [64, 56], [72, 63], [80, 70]];
const SPOUSE_CDN_WORK = [0, 5, 7, 8, 9, 10];
const yrs = (n: number) => Math.max(0, Math.min(5, Math.floor(n)));

export interface CrsResult {
  total: number;
  core: number;
  spouse: number;
  transfer: number;
  additional: number;
  lines: { label: string; points: number }[];
}

export function calculateCrs(i: CrsInput): CrsResult {
  const s = i.hasSpouse;
  const lines: { label: string; points: number }[] = [];
  const add = (label: string, points: number) => { lines.push({ label, points }); return points; };

  // A. Core / human capital
  let core = 0;
  core += add('Age', agePoints(i.age, s));
  core += add('Level of education', EDU_CORE[i.education][s ? 1 : 0]);
  core += add('First official language', i.firstLang.reduce((t, c) => t + firstLangPer(c, s), 0));
  const second = i.secondLang ? Math.min(s ? 22 : 24, i.secondLang.reduce((t, c) => t + secondLangPer(c), 0)) : 0;
  core += add('Second official language', second);
  core += add('Canadian work experience', CDN_WORK[yrs(i.canadianWorkYears)][s ? 1 : 0]);

  // B. Spouse or partner factors
  let spouse = 0;
  if (s) {
    spouse += add("Partner's education", EDU_SPOUSE[i.spouseEducation]);
    spouse += add("Partner's official language", i.spouseLang ? Math.min(20, i.spouseLang.reduce((t, c) => t + spouseLangPer(c), 0)) : 0);
    spouse += add("Partner's Canadian work experience", SPOUSE_CDN_WORK[yrs(i.spouseCanadianWorkYears)]);
  }

  // C. Skill transferability (max 100)
  const minClb = Math.min(...i.firstLang);
  const lang = minClb >= 9 ? 2 : minClb >= 7 ? 1 : 0; // 0 none, 1 CLB7+, 2 CLB9+
  const eduLevel = ['two_or_more', 'masters', 'phd'].includes(i.education) ? 2
    : ['one_year', 'two_year', 'bachelors'].includes(i.education) ? 1 : 0;
  const cdn = yrs(i.canadianWorkYears) >= 2 ? 2 : yrs(i.canadianWorkYears) === 1 ? 1 : 0;
  const foreign = i.foreignWorkYears >= 3 ? 2 : i.foreignWorkYears >= 1 ? 1 : 0;
  const grid = (a: number, b: number) => (a === 0 || b === 0 ? 0 : a === 2 && b === 2 ? 50 : a === 2 || b === 2 ? 25 : 13);
  const eduTotal = Math.min(50, grid(eduLevel, lang) + grid(eduLevel, cdn));
  const foreignTotal = Math.min(50, grid(foreign, lang) + grid(foreign, cdn));
  const cert = i.certificateOfQualification ? (minClb >= 7 ? 50 : minClb >= 5 ? 25 : 0) : 0;
  const transfer = Math.min(100, eduTotal + foreignTotal + cert);
  add('Skill transferability (education)', eduTotal);
  add('Skill transferability (foreign work)', foreignTotal);
  if (i.certificateOfQualification) add('Certificate of qualification (trades)', cert);

  // D. Additional points (max 600)
  let additional = 0;
  if (i.pnp) additional += add('Provincial nomination', 600);
  if (i.sibling) additional += add('Brother or sister in Canada', 15);
  if (i.canadianEducation !== 'none') additional += add('Education in Canada', i.canadianEducation === 'long' ? 30 : 15);
  if (i.french && Math.min(...i.french) >= 7) {
    const englishMin = i.english ? Math.min(...i.english) : 0;
    additional += add('French-language skills', englishMin >= 5 ? 50 : 25);
  }
  additional = Math.min(600, additional);

  const total = core + spouse + transfer + additional;
  return { total, core, spouse, transfer, additional, lines: lines.filter((l) => l.points > 0) };
}

// --- Test score → CLB -------------------------------------------------------
// IELTS General Training equivalency published by IRCC. Order of abilities:
// speaking, listening, reading, writing.
const IELTS: { listening: number[]; reading: number[]; writing: number[]; speaking: number[] } = {
  // band needed for CLB 4,5,6,7,8,9,10
  listening: [4.5, 5.0, 5.5, 6.0, 7.5, 8.0, 8.5],
  reading: [3.5, 4.0, 5.0, 6.0, 6.5, 7.0, 8.0],
  writing: [4.0, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5],
  speaking: [4.0, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5],
};
const fromBands = (band: number, table: number[]) => {
  let clb = 0;
  table.forEach((min, idx) => { if (band >= min) clb = idx + 4; });
  return clb;
};
export const ieltsToClb = (s: number, l: number, r: number, w: number): Abilities =>
  [fromBands(s, IELTS.speaking), fromBands(l, IELTS.listening), fromBands(r, IELTS.reading), fromBands(w, IELTS.writing)];
// CELPIP-General scores map straight onto CLB levels (capped at 10 for CRS).
export const celpipToClb = (s: number, l: number, r: number, w: number): Abilities =>
  [s, l, r, w].map((v) => (v >= 4 ? Math.min(10, Math.floor(v)) : 0)) as Abilities;
