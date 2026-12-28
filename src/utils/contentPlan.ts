import { supabase } from '../lib/supabase';

/** One planned article from the content calendar (table content_plan). */
export interface PlanTopic {
  plan_key: string;
  plan_date: string;
  slot: string | null;
  category: string | null;
  headline: string;
  audience: string | null;
  format: string | null;
  angle: string | null;
  outline: string[];
  original_element: string | null;
  sources: string | null;
  search_phrase: string | null;
  image: string | null;
  occasion: string | null;
  status: 'planned' | 'drafting' | 'published' | 'skipped';
  article_id: string | null;
}

/** The brief sent to the drafting function alongside the topic. */
export interface DraftBrief {
  headline: string;
  audience?: string;
  format?: string;
  angle?: string;
  outline: string[];
  original_element?: string;
  sources?: string;
  search_phrase?: string;
}

/**
 * Planned topics a writer can start a new article from: not yet published,
 * not an "update an existing article" task, from two weeks ago onwards.
 */
export async function fetchPlanTopics(): Promise<PlanTopic[]> {
  const since = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from('content_plan')
    .select('*')
    .in('status', ['planned', 'drafting'])
    .gte('plan_date', since)
    .order('plan_date')
    .order('slot');
  if (error) throw error;
  const topics = ((data as PlanTopic[]) || []).filter((t) => (t.format || '').toLowerCase() !== 'update existing article');
  // Topics marked timely in the calendar's Occasion column go first, keeping date order within each group.
  const isTimely = (t: PlanTopic) => /timely/i.test((t as PlanTopic & { occasion?: string }).occasion || '');
  return [...topics.filter(isTimely), ...topics.filter((t) => !isTimely(t))];
}

export function briefFor(t: PlanTopic): DraftBrief {
  return {
    headline: t.headline,
    audience: t.audience || undefined,
    format: t.format || undefined,
    angle: t.angle || undefined,
    outline: t.outline || [],
    original_element: t.original_element || undefined,
    sources: t.sources || undefined,
    search_phrase: t.search_phrase || undefined,
  };
}

/** Human-readable brief for the notes box, so the writer sees everything. */
export function briefAsNotes(t: PlanTopic): string {
  const lines = [
    `Audience: ${t.audience || '-'}`,
    `Format: ${t.format || '-'}`,
    `Angle: ${t.angle || '-'}`,
    `Sections (H2): ${(t.outline || []).join(' | ') || '-'}`,
    `Original element to add: ${t.original_element || '-'}`,
    `Sources to check: ${t.sources || '-'}`,
    `Search phrase: ${t.search_phrase || '-'}`,
    t.image ? `Image: ${t.image}` : '',
    t.occasion ? `Occasion: ${t.occasion}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

export async function markPlanTopic(planKey: string, status: PlanTopic['status'], articleId?: string | null) {
  const update: Record<string, unknown> = { status, updated_at: new Date().toISOString() };
  if (articleId !== undefined) update.article_id = articleId;
  const { error } = await supabase.from('content_plan').update(update).eq('plan_key', planKey);
  if (error) console.warn('content plan update failed:', error.message);
}
