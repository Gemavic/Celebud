// "Read also" links placed inside an article's text.
//
// Links in the body of a story carry more weight with readers and with
// Google than a list at the end. The related articles come from the
// related_articles() database function (TF-IDF similarity, refreshed every
// 30 minutes); this file only decides where in the text they go.
//
// Placement: after the paragraph 40% of the way through the story, and a
// second one after the paragraph 75% of the way through when the story has
// at least 10 paragraphs, moved to the nearest gap between two ordinary
// paragraphs. Only paragraphs at the top level count, never ones
// inside a table, list, quote or figure, so the link cannot break them.
// Stories with fewer than 6 paragraphs get no inline link.
//
// server/render.ts carries a copy of this logic for the pages Google reads;
// keep the two in step.

export interface ReadAlsoLink {
  id: string;
  title: string;
  slug?: string | null;
}

import { buildArticleUrl } from './articleUrl';

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Offsets just after each top-level </p>. */
export function topLevelParagraphEnds(html: string): number[] {
  const ends: number[] = [];
  let depth = 0;
  const re = /<(\/?)(table|ul|ol|blockquote|figure|pre)\b[^>]*>|<\/p>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[2]) depth = Math.max(0, depth + (m[1] ? -1 : 1));
    else if (depth === 0) ends.push(m.index + m[0].length);
  }
  return ends;
}

export function readAlsoHtml(link: ReadAlsoLink): string {
  const href = buildArticleUrl(link);
  // A <div>, not a <p>: code that splits the story on '</p>' must not count it.
  return (
    `<div class="read-also not-prose my-6 border-l-4 border-red-600 bg-red-50 px-4 py-3 rounded-r-lg">` +
    `<span class="font-semibold text-red-700">Read also: </span>` +
    `<a href="${href}" class="font-semibold">${escapeHtml(link.title)}</a>` +
    `</div>`
  );
}

export function insertReadAlso(html: string, links: ReadAlsoLink[]): string {
  if (!html || links.length === 0) return html;
  const ends = topLevelParagraphEnds(html);
  if (ends.length < 6) return html;
  // Prefer a gap between two ordinary paragraphs, so the box never sits
  // between a paragraph and the table, list or heading it introduces.
  const before = (i: number) => /^\s*<p[\s>]/i.test(html.slice(ends[i], ends[i] + 40));
  const pick = (target: number, min: number) => {
    for (let d = 0; d < ends.length; d++) {
      for (const i of [target + d, target - d]) {
        if (i >= min && i < ends.length - 1 && before(i)) return i;
      }
    }
    return -1;
  };
  const first = pick(Math.floor(ends.length * 0.4) - 1, 1);
  if (first < 0) return html;
  const spots = [ends[first]];
  if (ends.length >= 10 && links.length > 1) {
    const second = pick(Math.floor(ends.length * 0.75) - 1, first + 3);
    if (second > first) spots.push(ends[second]);
  }
  let out = html;
  // Insert from the end so earlier offsets stay valid.
  for (let i = spots.length - 1; i >= 0; i--) {
    out = out.slice(0, spots[i]) + readAlsoHtml(links[i]) + out.slice(spots[i]);
  }
  return out;
}
