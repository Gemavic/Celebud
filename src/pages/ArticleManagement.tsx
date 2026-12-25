import { useEffect, useState, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { usePermissions } from '../hooks/usePermissions';
import { supabase } from '../lib/supabase';
import { RecategorizeArticle } from '../components/RecategorizeArticle';
import { RichTextEditor } from '../components/RichTextEditor';
import { toEditableHtml } from '../utils/articleContent';
import { checkArticleCompliance, type ComplianceViolation } from '../utils/articleCompliance';
import { findAiTells } from '../utils/aiTells';
import { sanitizeHtml } from '../utils/htmlSanitizer';
import { getVideoEmbedUrl, getVideoThumbnail, isEmbeddableVideoUrl } from '../utils/videoEmbed';
import { Search, Filter, RefreshCw, Eye, Calendar, Pencil, Trash2, X, Save, CheckCircle, Share2, Send, Copy, CheckCheck, Facebook, MessageCircle, Bell, Plus, Sparkles, AlertTriangle, Image as ImageIcon, Video, FileText, Pin, Archive, Clock } from 'lucide-react';
import { formatDistanceToNow } from '../utils/date';
import { fetchPlanTopics, briefFor, briefAsNotes, markPlanTopic, type PlanTopic } from '../utils/contentPlan';

// Posts to the CelebUD Facebook Page + Telegram channel via the
// share-to-socials edge function on the Celebud project (fully migrated
// off the old Gemavic Academy project; the FACEBOOK_PAGE_ACCESS_TOKEN,
// TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID secrets live here now).
// Function must be deployed with JWT verification off; open CORS.
const SHARE_ENDPOINT = 'https://bwtrtzvlqvykobmlfjcl.supabase.co/functions/v1/dynamic-worker';

async function queueShareRequest(article: Article): Promise<string> {
  const res = await fetch(SHARE_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      article: {
        id: article.id,
        title: article.title,
        description: article.description || undefined,
        thumbnail_url: article.thumbnail_url || undefined,
        category_name: article.categories?.name,
      },
    }),
  });
  if (!res.ok) throw new Error(`Share service error (${res.status})`);
  const data = await res.json();
  const result = data?.results?.[0];
  const fb = result?.facebook;
  const tg = result?.telegram;
  if (fb && !fb.success) {
    throw new Error('Facebook: ' + (fb.error || 'post failed') + (tg ? ' (Telegram posted OK)' : ''));
  }
  return `Posted to Facebook${fb?.post_id ? '' : ''}${tg ? ' & Telegram' : ' (Telegram failed)'}`;
}

interface Author {
  id: string;
  name: string;
  bio: string | null;
  disclaimer: string | null;
  auto_bio_enabled: boolean;
}

interface BioProfile {
  id: string;
  author_id: string;
  label: string;
  bio: string | null;
  disclaimer: string | null;
  category_slugs: string[];
  is_default: boolean;
}

interface Article {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  content: string | null;
  thumbnail_url: string | null;
  category_id: string | null;
  author_id: string | null;
  author_bio_snapshot: string | null;
  author_disclaimer_snapshot: string | null;
  media_type: string | null;
  external_url: string | null;
  published_at: string;
  views_count: number;
  comments_count: number;
  is_featured: boolean;
  is_trending: boolean;
  /** Pinned articles stay on the site until an editor removes them. */
  is_pinned?: boolean;
  /** Written in-house — never eligible for automated rewriting. */
  is_manual?: boolean | null;
  /** False = hidden from the site/sitemap (a teaser, a rewrite draft, or a blocked save). */
  is_published?: boolean;
  /** Set once an article has been rewritten or saved by an editor. */
  enriched_at?: string | null;
  /** When set, the article is hidden until this moment, then published automatically. */
  scheduled_publish_at?: string | null;
  seo_title: string | null;
  seo_keywords: string | null;
  categories: {
    id: string;
    name: string;
    slug: string;
  } | null;
}

// ---- Scheduled publishing helpers -------------------------------------
// <input type="datetime-local"> works in the editor's own time zone; the
// database stores an exact moment (UTC). Readers are mostly in Lagos, so the
// editor also shows the Lagos time of the chosen moment.
function toLocalInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtWhen(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
    ...(timeZone ? { timeZone } : {}),
  });
}

export function ArticleManagement() {
  const { profile, user } = useAuth();
  const { canApportionArticles } = usePermissions();
  // Whether the SIGNED-IN account is an approved reporter, checked once per
  // session. Reporters get is_admin too (Article Management access), so
  // is_admin alone can't tell them apart from the owner. This is what lets
  // the compliance gate apply to a reporter's own drafts while never
  // touching the owner's — regardless of which byline or tool the article
  // came from. null while unknown; the gate treats null as "not a reporter"
  // so nothing is blocked before this resolves.
  const [isReporterAccount, setIsReporterAccount] = useState<boolean | null>(null);
  useEffect(() => {
    if (!user) { setIsReporterAccount(null); return; }
    let cancelled = false;
    supabase
      .from('reporter_applications')
      .select('id')
      .eq('user_id', user.id)
      .eq('status', 'approved')
      .maybeSingle()
      .then(({ data }) => { if (!cancelled) setIsReporterAccount(!!data); });
    return () => { cancelled = true; };
  }, [user]);
  const [articles, setArticles] = useState<Article[]>([]);
  const [loading, setLoading] = useState(true);
  // Article rebuild (AI re-reporting + SEO + thumbnails), run in batches.
  const [enriching, setEnriching] = useState(false);
  const [enrichStop, setEnrichStop] = useState(false);
  const [enrichStatus, setEnrichStatus] = useState<string | null>(null);
  const [enrichError, setEnrichError] = useState<string | null>(null);
  const [enrichDone, setEnrichDone] = useState(0);
  const [enrichRemaining, setEnrichRemaining] = useState<number | null>(null);
  // AI images cost roughly 8x a text rewrite, so they stay off unless asked.
  const [enrichImages, setEnrichImages] = useState(false);
  const [enrichQueue, setEnrichQueue] = useState<number | null>(null);
  // 'high-value' rewrites only the categories worth paying for (~40% of the
  // queue); 'all' rewrites everything including sports and celebrity wire.
  const [enrichScope, setEnrichScope] = useState<'high-value' | 'all'>('high-value');
  const [searchQuery, setSearchQuery] = useState('');
  // Debounced value actually sent to the database, so a search does not fire
  // a request per keystroke.
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [articlePage, setArticlePage] = useState(0);
  const [hasMoreArticles, setHasMoreArticles] = useState(false);
  // Fetched teasers stay unpublished (hidden from the site/sitemap) until
  // rewritten. This is how an admin finds and acts on that backlog.
  const [showUnpublishedOnly, setShowUnpublishedOnly] = useState(false);
  const [unpublishedCount, setUnpublishedCount] = useState<number | null>(null);
  // Repairs articles still pointing at a publisher's own image server.
  const [repairingThumbs, setRepairingThumbs] = useState(false);
  const [repairResult, setRepairResult] = useState<string | null>(null);
  const [auditingCompliance, setAuditingCompliance] = useState(false);
  const [complianceAuditResult, setComplianceAuditResult] = useState<string | null>(null);
  const [repairingUnpublish, setRepairingUnpublish] = useState(false);
  const [repairUnpublishResult, setRepairUnpublishResult] = useState<string | null>(null);
  const [repairingBrokenImages, setRepairingBrokenImages] = useState(false);
  const [repairBrokenImagesResult, setRepairBrokenImagesResult] = useState<string | null>(null);
  // The real count across the whole table, independent of how many rows are
  // currently loaded — the stat card used to show articles.length, which is
  // just the page size, not the actual total.
  const [totalArticleCount, setTotalArticleCount] = useState<number | null>(null);
  const ARTICLES_PAGE_SIZE = 50;

  useEffect(() => {
    const t = setTimeout(() => {
      setSearchTerm(searchQuery.trim());
      setArticlePage(0);
    }, 350);
    return () => clearTimeout(t);
  }, [searchQuery]);
  const [categories, setCategories] = useState<Array<{ id: string; name: string; slug: string }>>([]);
  const [authors, setAuthors] = useState<Author[]>([]);
  const [bioProfiles, setBioProfiles] = useState<BioProfile[]>([]);
  const [editingArticle, setEditingArticle] = useState<Article | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [editForm, setEditForm] = useState({
    title: '',
    description: '',
    content: '',
    thumbnail_url: '',
    category_id: '',
    author_id: '',
    media_type: 'article',
    external_url: '',
    is_featured: false,
    is_trending: false,
    is_pinned: false,
    seo_title: '',
    seo_keywords: '',
    schedule_at: '',
  });
  const [saving, setSaving] = useState(false);
  const [aiTopic, setAiTopic] = useState('');
  const [aiNotes, setAiNotes] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiGenerated, setAiGenerated] = useState(false);
  // Topics from the content calendar (content_plan). Choosing one fills the
  // AI panel and the article fields, and is sent to the drafting function
  // as a brief so the draft follows the planned sections.
  const [planTopics, setPlanTopics] = useState<PlanTopic[]>([]);
  const [planLoading, setPlanLoading] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<PlanTopic | null>(null);
  const [thumbnailUploading, setThumbnailUploading] = useState(false);
  const [thumbnailUploadError, setThumbnailUploadError] = useState<string | null>(null);
  const [thumbnailGenerating, setThumbnailGenerating] = useState(false);
  const [thumbnailMatching, setThumbnailMatching] = useState(false);
  const [illustrating, setIllustrating] = useState(false);
  const [illustrateProgress, setIllustrateProgress] = useState<{ done: number; total: number } | null>(null);
  const [illustrateError, setIllustrateError] = useState<string | null>(null);
  // Set only after a failed Save attempt, so the banner doesn't nag while
  // someone is still mid-draft — it appears the moment publishing is
  // actually blocked, with the exact reasons.
  const [publishBlockedBy, setPublishBlockedBy] = useState<ComplianceViolation[] | null>(null);
  const [selectedBioProfileId, setSelectedBioProfileId] = useState('');
  const [articleBioForm, setArticleBioForm] = useState({ bio: '', disclaimer: '' });
  const [bioGenerating, setBioGenerating] = useState(false);
  const [bioGenError, setBioGenError] = useState<string | null>(null);
  const [bioAiGenerated, setBioAiGenerated] = useState(false);
  const [saveProfileEnabled, setSaveProfileEnabled] = useState(false);
  const [saveProfileLabel, setSaveProfileLabel] = useState('');
  const [saveProfileCategorySlugs, setSaveProfileCategorySlugs] = useState<string[]>([]);
  const [savingBioProfile, setSavingBioProfile] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [notifyingId, setNotifyingId] = useState<string | null>(null);
  const [notifyResult, setNotifyResult] = useState<string | null>(null);
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [assignedId, setAssignedId] = useState<string | null>(null);
  const [shareArticle, setShareArticle] = useState<Article | null>(null);
  const [sharePosting, setSharePosting] = useState(false);
  const [shareResult, setShareResult] = useState<string | null>(null);
  const [selectedArticles, setSelectedArticles] = useState<Set<string>>(new Set());
  const [bulkPosting, setBulkPosting] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number; results: string[] } | null>(null);
  // Shared by bulk archive and bulk delete.
  const [bulkWorking, setBulkWorking] = useState(false);
  // Which single article is being rewritten by hand right now.
  const [rewritingId, setRewritingId] = useState<string | null>(null);
  const [fetchingNews, setFetchingNews] = useState(false);
  const [fetchNewsResult, setFetchNewsResult] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (profile?.is_admin) {
      fetchCategories();
      fetchAuthors();
      fetchBioProfiles();
    }
  }, [profile]);

  // Category or search changing starts a fresh page-0 fetch; paging forward
  // (articlePage incrementing via "Load more") fetches the next page and
  // appends. Both are driven from this single effect so they can never
  // race each other.
  useEffect(() => {
    if (profile?.is_admin) fetchArticles(articlePage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, selectedCategory, searchTerm, articlePage, showUnpublishedOnly]);

  useEffect(() => {
    if (!profile?.is_admin) return;
    supabase
      .from('media_content')
      .select('id', { count: 'exact', head: true })
      .eq('media_type', 'article')
      .eq('is_published', false)
      .then(({ count }) => setUnpublishedCount(count ?? 0));
  }, [profile, articles.length]);

  const fetchBioProfiles = async () => {
    try {
      const { data, error } = await supabase
        .from('author_bio_profiles')
        .select('id, author_id, label, bio, disclaimer, category_slugs, is_default')
        .order('label');
      if (error) throw error;
      setBioProfiles(data || []);
    } catch (err) {
      console.error('Error fetching bio profiles:', err);
    }
  };

  // Picks the profile whose category_slugs include the article's category,
  // else that author's default/general profile, else null (blank) —
  // mirrors the same fallback logic used server-side in fetch-news.
  // Keeps the Stop button responsive: the batch loop below reads this ref,
  // which updates immediately, rather than state captured in its closure.
  const enrichStopRef = useRef(false);

  /**
   * Rebuilds fetched articles into properly written stories with SEO and
   * matching thumbnails. The edge function handles one batch per call and
   * reports how many are left, so this keeps calling it until the queue is
   * empty (or the admin stops it). Safe to stop and resume — finished
   * articles are marked and never reprocessed.
   */
  // How many articles still need rebuilding, so the cost is visible upfront.
  // Must mirror HIGH_VALUE_CATEGORIES in the enrich-articles function so the
  // count and cost shown here describe the same articles it will process.
  const HIGH_VALUE_SLUGS = [
    'fin-advisor', 'finance', 'business', 'immigration',
    'health', 'legal', 'education', 'politics',
  ];

  const loadEnrichQueue = async (scope: 'high-value' | 'all') => {
    let q = supabase
      .from('media_content')
      .select(scope === 'all' ? 'id' : 'id, categories!inner(slug)', { count: 'exact', head: true })
      .eq('media_type', 'article')
      .or('is_manual.is.null,is_manual.eq.false')
      .not('external_url', 'is', null)
      .is('enriched_at', null)
      .lt('enrichment_attempts', 2);
    if (scope === 'high-value') q = q.in('categories.slug', HIGH_VALUE_SLUGS);
    const { count } = await q;
    setEnrichQueue(count ?? 0);
  };

  useEffect(() => { loadEnrichQueue(enrichScope); }, [enrichScope]);

  /**
   * @param maxArticles stop after roughly this many (a measured test run);
   *                    omit to work through the whole queue.
   */
  const runEnrichment = async (maxArticles?: number) => {
    setEnriching(true);
    setEnrichStop(false);
    enrichStopRef.current = false;
    setEnrichError(null);
    setEnrichDone(0);
    setEnrichStatus('Starting…');

    let totalDone = 0;
    let totalFailed = 0;
    // Measured from Google's token counts, not estimated.
    let totalCost = 0;

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('You must be signed in as an admin to do this.');
      const endpoint = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/enrich-articles`;

      for (;;) {
        if (enrichStopRef.current) {
          setEnrichStatus(`Stopped. ${totalDone} article${totalDone === 1 ? '' : 's'} rebuilt so far.`);
          break;
        }

        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            limit: maxArticles ? Math.min(maxArticles, 30) : 30,
            withImages: enrichImages,
            scope: enrichScope,
          }),
        });

        const data: {
          error?: string; processed?: number; failed?: number;
          remaining?: number; errors?: string[]; billingStopped?: boolean;
          usage?: { costUsd?: number; costPerArticleUsd?: number; thoughtTokens?: number };
        } = await response.json();

        totalCost += data.usage?.costUsd || 0;

        if (!response.ok) throw new Error(data.error || `Rebuild failed (status ${response.status}).`);

        // Out of Google credit: stop straight away rather than keep calling
        // and racking up failures.
        if (data.billingStopped) {
          setEnrichRemaining(data.remaining ?? 0);
          throw new Error(
            `Stopped: your Google AI credit is exhausted. ${totalDone + (data.processed || 0)} articles were rebuilt before this. Top up at aistudio.google.com, then press Start rebuild again — nothing already finished will be charged twice.`
          );
        }

        totalDone += data.processed || 0;
        totalFailed += data.failed || 0;
        setEnrichDone(totalDone);
        setEnrichRemaining(data.remaining ?? 0);

        // Measured test run: stop after the sample so the real per-article
        // cost can be checked before committing to the whole archive.
        if (maxArticles && totalDone >= maxArticles) {
          const each = totalDone > 0 ? totalCost / totalDone : 0;
          setEnrichStatus(
            `Test run: ${totalDone} rebuilt for $${totalCost.toFixed(3)} — that is $${each.toFixed(4)} per article. ` +
            `The remaining ${(data.remaining ?? 0).toLocaleString()} would cost about $${((data.remaining ?? 0) * each).toFixed(2)}.`
          );
          break;
        }

        if (!data.remaining || data.remaining <= 0) {
          setEnrichStatus(`Finished. ${totalDone} article${totalDone === 1 ? '' : 's'} rebuilt${totalFailed ? `, ${totalFailed} skipped` : ''} — actual cost $${totalCost.toFixed(2)}.`);
          break;
        }

        // A batch that manages nothing at all means every article in it
        // failed — stop rather than spinning through the whole archive.
        if ((data.processed || 0) === 0 && (data.failed || 0) > 0) {
          throw new Error(data.errors?.[0] || 'Every article in this batch failed — stopping.');
        }

        setEnrichStatus(`Rebuilt ${totalDone} — actual spend so far $${totalCost.toFixed(2)}. ${data.remaining.toLocaleString()} to go.`);
      }

      await fetchArticles();
    } catch (err: unknown) {
      setEnrichError(err instanceof Error ? err.message : 'Rebuild failed');
    } finally {
      setEnriching(false);
    }
  };

  /**
   * Rewrites ONE article, chosen by hand.
   *
   * Automatic rewriting is switched off — articles are published as short
   * attributed teasers and stay that way until someone decides a particular
   * story is worth the cost. This is that decision, one article at a time.
   */
  /**
   * Manually triggers a news import, authenticated as the signed-in admin.
   *
   * fetch-news now requires either an admin session or the scheduled job's
   * cron secret — this is the admin-session path, replacing the public
   * homepage trigger that had no authentication at all.
   */
  const fetchNewsNow = async () => {
    setFetchingNews(true);
    setFetchNewsResult(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('You must be signed in as an admin.');

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/fetch-news`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Fetch failed (status ${res.status}).`);

      setFetchNewsResult(
        `Imported ${data.totalAdded ?? 0} article${(data.totalAdded ?? 0) === 1 ? '' : 's'}` +
        (data.skippedLowQuality ? ` — ${data.skippedLowQuality} rejected by the quality gate` : '') +
        '.'
      );
      await fetchArticles();
    } catch (err) {
      setFetchNewsResult(`Error: ${err instanceof Error ? err.message : 'Fetch failed'}`);
    } finally {
      setFetchingNews(false);
    }
  };

  const rewriteOne = async (article: Article) => {
    setRewritingId(article.id);
    setNotifyResult(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('You must be signed in as an admin.');

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/enrich-articles`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
          // ids targets exactly this article and nothing else.
          body: JSON.stringify({ ids: [article.id], withImages: false }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Rewrite failed (${res.status}).`);

      if (data.billingStopped) {
        throw new Error('Google AI credit is exhausted — top up at aistudio.google.com.');
      }
      if (!data.processed) {
        throw new Error(
          data.errors?.[0] ||
          'Nothing was rewritten — the source page may be paywalled or too short to work from.'
        );
      }

      // processed can be true even when nothing publishable came out — the
      // source was too thin to rewrite, so only metadata was touched and the
      // article stays hidden (is_published stays false). Don't call that
      // success, or the admin will think it's live when it still isn't.
      if (data.metadataOnly) {
        throw new Error(
          'Source was too thin to rewrite into a real article — it stays unpublished. Consider deleting it instead.'
        );
      }

      const cost = data.usage?.costUsd;
      setNotifyResult(
        `Rewritten as a draft${cost ? ` — cost $${cost.toFixed(3)}` : ''}. It is NOT live yet: open it with Edit, add CelebUD's own angle (what it means for our readers), then Save to publish.`
      );
      await fetchArticles();
    } catch (err) {
      setNotifyResult(`Error: ${err instanceof Error ? err.message : 'Rewrite failed'}`);
    } finally {
      setRewritingId(null);
      setTimeout(() => setNotifyResult(null), 6000);
    }
  };

  /**
   * Sweeps hand-written articles SAVED BY A REPORTER against the same
   * structure gate saveArticle() applies going forward, and unpublishes
   * whichever ones fail it. New saves are caught automatically now — this
   * is for the backlog that published before the gate existed.
   *
   * Deliberately scoped to saved_by, not just is_manual: an article with
   * saved_by = NULL (everything saved before that column existed — this
   * includes the owner's own Editorial-drafted work) or saved_by = the
   * owner's own account is left alone regardless of its structure. This is
   * an editorial decision, not a formatting one — only a reporter's own
   * work is swept, on purpose.
   *
   * Uses the exact same checkArticleCompliance() the Save button uses, so
   * the rule can never drift between what's caught on save and on audit.
   * Nothing is deleted — unpublishing only hides the article (same
   * reversible switch fetched teasers use); Save it again once fixed.
   */
  const auditCompliance = async () => {
    setAuditingCompliance(true);
    setComplianceAuditResult('Checking reporter-submitted articles…');
    try {
      const { data: reporterRows, error: repErr } = await supabase
        .from('reporter_applications')
        .select('user_id')
        .eq('status', 'approved')
        .not('user_id', 'is', null);
      if (repErr) throw repErr;

      const reporterIds = [...new Set((reporterRows || []).map((r) => r.user_id as string))];
      if (reporterIds.length === 0) {
        setComplianceAuditResult('No approved reporters with a linked account yet — nothing to check.');
        return;
      }

      const { data, error } = await supabase
        .from('media_content')
        .select('id, title, content, description, is_published, is_pinned')
        .eq('media_type', 'article')
        .eq('is_manual', true)
        .in('saved_by', reporterIds);
      if (error) throw error;

      const rows = (data as { id: string; title: string; content: string | null; description: string | null; is_published: boolean; is_pinned: boolean | null }[]) || [];
      const failing = rows.filter((r) => !checkArticleCompliance(r.content || '', { isPinned: !!r.is_pinned, description: r.description || '' }).passed);
      const toUnpublish = failing.filter((r) => r.is_published);

      if (toUnpublish.length > 0) {
        const CHUNK = 50;
        for (let i = 0; i < toUnpublish.length; i += CHUNK) {
          const chunk = toUnpublish.slice(i, i + CHUNK).map((r) => r.id);
          const { error: upErr } = await supabase
            .from('media_content')
            .update({ is_published: false })
            .in('id', chunk);
          if (upErr) throw upErr;
        }
      }

      setComplianceAuditResult(
        `Checked ${rows.length} reporter-submitted article${rows.length === 1 ? '' : 's'}. ` +
        `${failing.length} fail${failing.length === 1 ? 's' : ''} the house structure` +
        (toUnpublish.length > 0
          ? ` — ${toUnpublish.length} unpublished just now (still saved, nothing lost).`
          : failing.length > 0 ? ' — already unpublished.' : '.') +
        (failing.length > 0 ? ' Use "Show only unpublished" below to find and rewrite them.' : '')
      );
      await fetchArticles();
    } catch (err) {
      setComplianceAuditResult(`Error: ${err instanceof Error ? err.message : 'Audit failed'}`);
    } finally {
      setAuditingCompliance(false);
    }
  };

  /**
   * One-time repair, not an ongoing tool. The FIRST version of the
   * compliance gate checked every is_manual article regardless of who
   * wrote it, and applied the informational-guide template (Q&A, Key
   * Takeaways, a comparison table) to pinned tribute/celebration pieces —
   * a genre that was never going to have any of that. Running it
   * unpublished 62 pinned Originals that were perfectly fine. Both bugs
   * (missing genre awareness, missing reporter scoping) are fixed now, but
   * fixing the code doesn't undo what it already did to the data — this
   * does that: re-checks every currently-unpublished hand-written article
   * with the CORRECTED, genre-aware rule and republishes anything that now
   * passes. Genuinely non-compliant work (an actual Word-paste article)
   * still fails the corrected check too and stays hidden, correctly.
   */
  /**
   * Restores articles that were only ever hidden by the compliance gate
   * itself — never a human choice. Two distinct causes have shipped
   * wrongly-hidden articles, and this repairs both in one pass:
   *
   *  1. The pinned-genre bug: the gate used to grade tribute/celebration
   *     pieces against the informational-guide template. Fixed by the
   *     isPinned exemption in checkArticleCompliance — re-checking as-is
   *     catches these.
   *  2. Word-paste leftovers: several guide articles (NOC TEER Code,
   *     Spousal Sponsorship, French Language Bonus, and others) were
   *     saved before paste-time sanitizing existed, so they still carry
   *     the full Word clipboard payload — <div>/<span> wrappers, a
   *     <style> block, and a <xml> block of <o:.../<w:.../<m:...>
   *     Office config elements — inflating a real ~1,400-word article to
   *     50KB and tripping both the disallowed-tags and oversized checks.
   *     The visible article underneath was already house-style compliant
   *     (h2 sections, blockquote, Q&A, Key Takeaways, Conclusion all
   *     present); only the invisible cruft was the problem. Running the
   *     same sanitizeHtml() that paste/drop already use strips it back
   *     out to ~11KB. Content is only overwritten when the CLEANED
   *     version is what makes it pass — an article that fails even after
   *     cleaning is left untouched and reported, not silently forced
   *     through.
   */
  const repairWrongfulUnpublish = async () => {
    setRepairingUnpublish(true);
    setRepairUnpublishResult('Checking previously-hidden articles…');
    try {
      const { data, error } = await supabase
        .from('media_content')
        .select('id, title, content, is_pinned')
        .eq('media_type', 'article')
        .eq('is_manual', true)
        .eq('is_published', false)
        // Scheduled articles are hidden on purpose until their time.
        .is('scheduled_publish_at', null);
      if (error) throw error;

      const rows = (data as { id: string; title: string; content: string | null; is_pinned: boolean | null }[]) || [];

      const toRestore: { id: string; content?: string }[] = [];
      const stillFailing: string[] = [];
      let cleanedCount = 0;

      for (const r of rows) {
        const original = r.content || '';
        const opts = { isPinned: !!r.is_pinned };
        if (checkArticleCompliance(original, opts).passed) {
          toRestore.push({ id: r.id });
          continue;
        }
        const cleaned = sanitizeHtml(original);
        if (checkArticleCompliance(cleaned, opts).passed) {
          toRestore.push({ id: r.id, content: cleaned });
          cleanedCount++;
        } else {
          stillFailing.push(r.title);
        }
      }

      if (toRestore.length > 0) {
        const CHUNK = 50;
        for (let i = 0; i < toRestore.length; i += CHUNK) {
          const chunk = toRestore.slice(i, i + CHUNK);
          for (const r of chunk) {
            const update: { is_published: boolean; content?: string } = { is_published: true };
            if (r.content !== undefined) update.content = r.content;
            const { error: upErr } = await supabase.from('media_content').update(update).eq('id', r.id);
            if (upErr) throw upErr;
          }
        }
      }

      setRepairUnpublishResult(
        `Checked ${rows.length} hidden article${rows.length === 1 ? '' : 's'} against the corrected rule. ` +
        `${toRestore.length} republished just now` +
        (cleanedCount > 0 ? ` (${cleanedCount} needed leftover Word-paste formatting cleaned out first)` : '') +
        (stillFailing.length > 0
          ? `; ${stillFailing.length} genuinely fail and stay hidden: ${stillFailing.slice(0, 5).join(', ')}` +
            (stillFailing.length > 5 ? `, and ${stillFailing.length - 5} more` : '') + '.'
          : '.')
      );
      await fetchArticles();
    } catch (err) {
      setRepairUnpublishResult(`Error: ${err instanceof Error ? err.message : 'Repair failed'}`);
    } finally {
      setRepairingUnpublish(false);
    }
  };

  /**
   * Strips inline images that can never load — src="blob:..." (a browser-
   * local reference from copying an image straight out of an AI chat tool
   * like Gemini or ChatGPT; only ever resolves in the tab that made it) or
   * src="data:..." (the whole image embedded as text, bloating the row
   * instead of using the real upload path). Real example this fixes: an
   * article with two <img src="blob:https://gemini.google.com/..."> tags,
   * each rendering as a broken icon with ", AI generated" floating next to
   * it as visible text.
   *
   * Paste and drag-drop are both fixed at the source now, so this is a
   * one-time cleanup for articles saved before that fix, not an ongoing
   * tool. Only the broken <img> is removed — the rest of the article, and
   * its publish state, is untouched. Scans every article, not just
   * hand-written ones: a broken image could have been pasted into any
   * article that was hand-edited at some point.
   */
  const repairBrokenInlineImages = async () => {
    setRepairingBrokenImages(true);
    setRepairBrokenImagesResult('Scanning articles for broken inline images…');
    try {
      // Serialized DOM content (editorRef.current.innerHTML) always
      // double-quotes attributes, so a single ilike pattern per scheme
      // covers every real row — no need for a compound .or() filter and
      // the escaping risk that comes with cramming multiple patterns
      // (quotes, colons) into one PostgREST filter string.
      const BROKEN_IMG_RE = /<img[^>]*\ssrc=["']?(?:blob:|data:)[^"'>]*["']?[^>]*>/gi;

      const [blobRows, dataRows] = await Promise.all([
        supabase.from('media_content').select('id, title, content').eq('media_type', 'article').ilike('content', '%src="blob:%'),
        supabase.from('media_content').select('id, title, content').eq('media_type', 'article').ilike('content', '%src="data:%'),
      ]);
      if (blobRows.error) throw blobRows.error;
      if (dataRows.error) throw dataRows.error;

      const byId = new Map<string, { id: string; title: string; content: string }>();
      for (const r of [...(blobRows.data || []), ...(dataRows.data || [])]) {
        byId.set(r.id, r as { id: string; title: string; content: string });
      }
      const rows = [...byId.values()];
      let articlesFixed = 0;
      let imagesRemoved = 0;

      for (const row of rows) {
        const matches = row.content.match(BROKEN_IMG_RE);
        if (!matches || matches.length === 0) continue;

        const cleaned = row.content.replace(BROKEN_IMG_RE, '');
        const { error: upErr } = await supabase
          .from('media_content')
          .update({ content: cleaned })
          .eq('id', row.id);
        if (upErr) throw upErr;

        articlesFixed++;
        imagesRemoved += matches.length;
      }

      setRepairBrokenImagesResult(
        articlesFixed > 0
          ? `Removed ${imagesRemoved} broken image${imagesRemoved === 1 ? '' : 's'} from ${articlesFixed} article${articlesFixed === 1 ? '' : 's'}. ` +
            `Nothing else in those articles changed — open one from Edit if you'd like to add a real photo in its place.`
          : 'No broken inline images found.'
      );
      await fetchArticles();
    } catch (err) {
      setRepairBrokenImagesResult(`Error: ${err instanceof Error ? err.message : 'Repair failed'}`);
    } finally {
      setRepairingBrokenImages(false);
    }
  };

  /**
   * Fixes both ways an article's picture can be wrong, in two passes.
   *
   * 'broken'  — the image points at the publisher's own server. It loads for
   *             us but returns 403 to a reader, so they see a broken icon.
   *             Copied into our storage, or replaced, or unpublished.
   * 'generic' — the image is one of the old category stock photos. It loads
   *             fine but says nothing about the story, which is why hundreds
   *             of unrelated articles looked identical. Upgraded to a real
   *             photo of the actual subject; if none is found the article
   *             simply keeps what it has and stays live.
   *
   * Pexels' free tier is hourly-rate-limited, so a full sweep of a large
   * archive takes several runs. Stopping early is normal, not a failure.
   */
  const repairThumbnails = async () => {
    setRepairingThumbs(true);
    setRepairResult('Checking…');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('You must be signed in as an admin.');

      const totals = { rehosted: 0, pexels: 0, unpub: 0, needsPhoto: 0, failed: 0, kept: 0 };
      let rateLimited = false;
      let remainingAtEnd = 0;

      for (const mode of ['broken', 'generic'] as const) {
        for (let round = 0; round < 80; round++) {
          const res = await fetch(
            `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/repair-thumbnails`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${session.access_token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ limit: 25, mode }),
            }
          );
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || `Repair failed (${res.status}).`);

          totals.rehosted += data.rehosted || 0;
          totals.pexels += data.replacedWithPexels || 0;
          totals.unpub += data.unpublished || 0;
          totals.needsPhoto += data.needsManualPhoto || 0;
          totals.failed += data.failed || 0;
          totals.kept += data.leftAsIs || 0;
          remainingAtEnd = data.remaining ?? 0;

          setRepairResult(
            `${mode === 'broken' ? 'Fixing broken pictures' : 'Replacing duplicate pictures'} — ` +
            `${totals.rehosted + totals.pexels} done, ${remainingAtEnd} to go…`
          );

          if (data.stoppedOnRateLimit) { rateLimited = true; break; }
          if (!data.processed || !data.remaining) break;
        }
        if (rateLimited) break;
      }

      setRepairResult(
        `${totals.rehosted} original photo${totals.rehosted === 1 ? '' : 's'} saved to your storage, ` +
        `${totals.pexels} given a real matching photo` +
        (totals.kept ? `, ${totals.kept} left unchanged (no better photo found)` : '') +
        (totals.unpub ? `, ${totals.unpub} unpublished (no picture at all)` : '') +
        (totals.needsPhoto ? `, ${totals.needsPhoto} pinned article${totals.needsPhoto === 1 ? '' : 's'} need${totals.needsPhoto === 1 ? 's' : ''} a photo added by hand (left live, never auto-hidden)` : '') +
        (totals.failed ? `, ${totals.failed} failed` : '') + '. ' +
        (rateLimited
          ? `Pexels' free hourly limit was reached with ${remainingAtEnd} still to go — everything above is saved. Press the button again in about an hour to continue.`
          : 'All done.')
      );
      await fetchArticles();
    } catch (err) {
      setRepairResult(`Error: ${err instanceof Error ? err.message : 'Repair failed'}`);
    } finally {
      setRepairingThumbs(false);
    }
  };

  const resolveBioProfileFor = (authorId: string, categoryId: string): BioProfile | null => {
    // Authors opted out of automatic bios are never auto-filled; their bio
    // must be picked or typed deliberately on each article.
    if (authors.find((a) => a.id === authorId)?.auto_bio_enabled === false) return null;
    const categorySlug = categories.find((c) => c.id === categoryId)?.slug;
    const authorProfiles = bioProfiles.filter((p) => p.author_id === authorId);
    const match = categorySlug ? authorProfiles.find((p) => (p.category_slugs || []).includes(categorySlug)) : undefined;
    const fallback = authorProfiles.find((p) => p.is_default);
    return match || fallback || null;
  };

  const fetchAuthors = async () => {
    try {
      const { data, error } = await supabase
        .from('authors')
        .select('id, name, bio, disclaimer, auto_bio_enabled')
        .order('name');
      if (error) throw error;
      setAuthors(data || []);
    } catch (err) {
      console.error('Error fetching authors:', err);
    }
  };

  const fetchCategories = async () => {
    try {
      const { data, error } = await supabase
        .from('categories')
        .select('id, name, slug')
        .order('name');

      if (error) throw error;
      setCategories(data || []);
    } catch (err) {
      console.error('Error fetching categories:', err);
    }
  };

  /**
   * Loads articles, searching and filtering server-side across the WHOLE
   * table rather than the currently-loaded page.
   *
   * Previously this fetched only the newest 50 rows, and the search box
   * filtered that same array client-side — so anything outside the newest
   * 50 (i.e. almost everything, with 1,900+ articles on the site) could
   * never be found no matter what was typed. "Total Articles" also showed
   * articles.length, which was really just the page size.
   */
  const fetchArticles = async (page = 0) => {
    setLoading(true);
    try {
      let query = supabase
        .from('media_content')
        .select(`
          id,
          title,
          slug,
          description,
          content,
          thumbnail_url,
          category_id,
          author_id,
          author_bio_snapshot,
          author_disclaimer_snapshot,
          media_type,
          external_url,
          published_at,
          views_count,
          comments_count,
          is_featured,
          is_trending,
          is_pinned,
          is_manual,
          is_published,
          enriched_at,
          scheduled_publish_at,
          seo_title,
          seo_keywords,
          categories:category_id (
            id,
            name,
            slug
          )
        `, { count: 'exact' })
        .in('media_type', ['article', 'video'])
        .order('published_at', { ascending: false });

      if (selectedCategory !== 'all') {
        if (selectedCategory === 'uncategorized') {
          query = query.is('category_id', null);
        } else {
          query = query.eq('category_id', selectedCategory);
        }
      }

      if (showUnpublishedOnly) {
        query = query.eq('is_published', false);
      }

      if (searchTerm) {
        // Strip PostgREST delimiters so a comma or parenthesis typed into
        // the search box cannot break out of the filter expression.
        const safe = searchTerm.replace(/[,()\\]/g, ' ').trim();
        if (safe) query = query.or(`title.ilike.%${safe}%,description.ilike.%${safe}%`);
      }

      const from = page * ARTICLES_PAGE_SIZE;
      const { data, error, count } = await query.range(from, from + ARTICLES_PAGE_SIZE - 1);

      if (error) throw error;
      const rows = data || [];
      setArticles((prev) => (page === 0 ? rows : [...prev, ...rows]));
      setTotalArticleCount(count ?? null);
      setHasMoreArticles(rows.length === ARTICLES_PAGE_SIZE);
    } catch (err) {
      console.error('Error fetching articles:', err);
    } finally {
      setLoading(false);
    }
  };

  const assignAuthor = async (articleId: string, authorId: string) => {
    setAssigningId(articleId);
    try {
      const { error } = await supabase
        .from('media_content')
        .update({ author_id: authorId })
        .eq('id', articleId);
      if (error) throw error;
      setArticles(prev => prev.map(a => a.id === articleId ? { ...a, author_id: authorId } : a));
      setAssignedId(articleId);
      setTimeout(() => setAssignedId(null), 2000);
    } catch (err) {
      console.error('Error assigning author:', err);
      alert('Failed to assign author. Please try again.');
    } finally {
      setAssigningId(null);
    }
  };

  const authorBtnClass = (authorName: string, isCurrent: boolean) => {
    const base = 'px-3 py-1.5 rounded-lg text-xs font-bold transition-all border-0 cursor-pointer';
    if (authorName.includes('Matthew'))
      return `${base} ${isCurrent ? 'bg-blue-600 text-white' : 'bg-blue-100 text-blue-700 hover:bg-blue-600 hover:text-white'}`;
    if (authorName.includes('Gbenga'))
      return `${base} ${isCurrent ? 'bg-green-600 text-white' : 'bg-green-100 text-green-700 hover:bg-green-600 hover:text-white'}`;
    if (authorName.includes('Victoria'))
      return `${base} ${isCurrent ? 'bg-orange-500 text-white' : 'bg-orange-100 text-orange-700 hover:bg-orange-500 hover:text-white'}`;
    return `${base} ${isCurrent ? 'bg-gray-700 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-700 hover:text-white'}`;
  };

  const handleRecategorize = () => {
    fetchArticles();
  };

  const resetBioPanel = () => {
    setSelectedBioProfileId('');
    setArticleBioForm({ bio: '', disclaimer: '' });
    setBioGenerating(false);
    setBioGenError(null);
    setBioAiGenerated(false);
    setSaveProfileEnabled(false);
    setSaveProfileLabel('');
    setSaveProfileCategorySlugs([]);
  };

  const openEditor = (article: Article) => {
    setEditingArticle(article);
    setPublishBlockedBy(null);
    setEditForm({
      title: article.title || '',
      description: article.description || '',
      content: toEditableHtml(article.content || ''),
      thumbnail_url: article.thumbnail_url || '',
      category_id: article.category_id || '',
      author_id: article.author_id || '',
      media_type: article.media_type || 'article',
      external_url: article.external_url || '',
      is_featured: article.is_featured || false,
      is_trending: article.is_trending || false,
      is_pinned: article.is_pinned || false,
      seo_title: article.seo_title || '',
      seo_keywords: article.seo_keywords || '',
      schedule_at: toLocalInput(article.scheduled_publish_at),
    });

    resetBioPanel();
    if (article.author_bio_snapshot || article.author_disclaimer_snapshot) {
      setArticleBioForm({
        bio: article.author_bio_snapshot || '',
        disclaimer: article.author_disclaimer_snapshot || '',
      });
      const matching = bioProfiles.find(
        (p) => p.author_id === article.author_id && p.bio === article.author_bio_snapshot && p.disclaimer === article.author_disclaimer_snapshot
      );
      if (matching) setSelectedBioProfileId(matching.id);
    } else if (article.author_id) {
      const resolved = resolveBioProfileFor(article.author_id, article.category_id || '');
      if (resolved) {
        setSelectedBioProfileId(resolved.id);
        setArticleBioForm({ bio: resolved.bio || '', disclaimer: resolved.disclaimer || '' });
      }
    }
  };

  // /admin/articles?edit=<id> opens that article straight in the editor —
  // the Newsroom tools link here after saving a draft.
  const [searchParams, setSearchParams] = useSearchParams();
  const deepLinkId = searchParams.get('edit');
  useEffect(() => {
    if (!profile?.is_admin || !deepLinkId) return;
    (async () => {
      const { data } = await supabase
        .from('media_content')
        .select('*, categories:category_id (id, name, slug)')
        .eq('id', deepLinkId)
        .maybeSingle();
      if (data) openEditor(data as unknown as Article);
      const next = new URLSearchParams(searchParams);
      next.delete('edit');
      setSearchParams(next, { replace: true });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.is_admin, deepLinkId]);

  const openNewArticle = () => {
    setIsCreatingNew(true);
    setPublishBlockedBy(null);
    setSelectedPlan(null);
    setPlanLoading(true);
    fetchPlanTopics()
      .then(setPlanTopics)
      .catch((e) => console.warn('Could not load the content plan:', e))
      .finally(() => setPlanLoading(false));
    setAiTopic('');
    setAiNotes('');
    setAiError(null);
    setAiGenerated(false);
    setEditForm({
      title: '',
      description: '',
      content: '',
      thumbnail_url: '',
      category_id: '',
      author_id: '',
      media_type: 'article',
      external_url: '',
      is_featured: false,
      is_trending: false,
      is_pinned: false,
      seo_title: '',
      seo_keywords: '',
      schedule_at: '',
    });
    resetBioPanel();
  };

  const closeEditor = () => {
    setEditingArticle(null);
    setIsCreatingNew(false);
    resetBioPanel();
  };

  // When the category changes mid-edit, re-suggest the matching profile —
  // but don't clobber a bio the admin already typed/generated.
  const handleCategoryChange = (categoryId: string) => {
    const updatedForm = { ...editForm, category_id: categoryId };
    setEditForm(updatedForm);
    if (updatedForm.author_id && !articleBioForm.bio && !articleBioForm.disclaimer) {
      const resolved = resolveBioProfileFor(updatedForm.author_id, categoryId);
      if (resolved) {
        setSelectedBioProfileId(resolved.id);
        setArticleBioForm({ bio: resolved.bio || '', disclaimer: resolved.disclaimer || '' });
      }
    }
  };

  const handleAuthorChange = (authorId: string) => {
    setEditForm({ ...editForm, author_id: authorId });
    resetBioPanel();
    const resolved = resolveBioProfileFor(authorId, editForm.category_id);
    if (resolved) {
      setSelectedBioProfileId(resolved.id);
      setArticleBioForm({ bio: resolved.bio || '', disclaimer: resolved.disclaimer || '' });
    }
  };

  const selectBioProfile = (profileId: string) => {
    setSelectedBioProfileId(profileId);
    setBioAiGenerated(false);
    if (!profileId) {
      setArticleBioForm({ bio: '', disclaimer: '' });
      return;
    }
    const profile = bioProfiles.find((p) => p.id === profileId);
    setArticleBioForm({ bio: profile?.bio || '', disclaimer: profile?.disclaimer || '' });
  };

  const generateArticleBio = async () => {
    if (!editForm.author_id) {
      setBioGenError('Pick an author first.');
      return;
    }
    setBioGenerating(true);
    setBioGenError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('You must be signed in as an admin to do this.');

      const author = authors.find((a) => a.id === editForm.author_id);
      const defaultProfile = bioProfiles.find((p) => p.author_id === editForm.author_id && p.is_default);
      const categoryName = categories.find((c) => c.id === editForm.category_id)?.name;

      const apiUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/generate-author-bio`;
      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorName: author?.name || 'Staff Writer',
          expertiseContext: defaultProfile?.bio || author?.bio || '',
          articleTitle: editForm.title || '(untitled)',
          articleCategory: categoryName,
          articleExcerpt: (editForm.description || editForm.content || '').slice(0, 600),
        }),
      });

      const data: { error?: string; bio?: string; disclaimer?: string } = await response.json();
      if (!response.ok) throw new Error(data.error || `Failed to generate bio (status ${response.status}).`);

      setArticleBioForm({ bio: data.bio || '', disclaimer: data.disclaimer || '' });
      setSelectedBioProfileId('');
      setBioAiGenerated(true);
    } catch (err: unknown) {
      setBioGenError(err instanceof Error ? err.message : 'Failed to generate bio');
    } finally {
      setBioGenerating(false);
    }
  };

  const toggleSaveProfileCategory = (slug: string) => {
    setSaveProfileCategorySlugs((prev) =>
      prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]
    );
  };

  const saveBioProfileNow = async () => {
    if (!editForm.author_id || !saveProfileLabel.trim()) return;
    setSavingBioProfile(true);
    try {
      const { data, error } = await supabase
        .from('author_bio_profiles')
        .insert({
          author_id: editForm.author_id,
          label: saveProfileLabel.trim(),
          bio: articleBioForm.bio || '',
          disclaimer: articleBioForm.disclaimer || '',
          category_slugs: saveProfileCategorySlugs,
          is_default: false,
        })
        .select('id, author_id, label, bio, disclaimer, category_slugs, is_default')
        .single();
      if (error) throw error;
      setBioProfiles((prev) => [...prev, data]);
      setSelectedBioProfileId(data.id);
      setSaveProfileEnabled(false);
      setSaveProfileLabel('');
      setSaveProfileCategorySlugs([]);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Failed to save profile');
    } finally {
      setSavingBioProfile(false);
    }
  };

  const choosePlanTopic = (planKey: string) => {
    const topic = planTopics.find((t) => t.plan_key === planKey) || null;
    setSelectedPlan(topic);
    if (!topic) return;
    setAiTopic(topic.headline);
    setAiNotes(briefAsNotes(topic));
    setAiError(null);
    const cat = categories.find((c) => c.name.toLowerCase() === (topic.category || '').toLowerCase());
    setEditForm((f) => ({
      ...f,
      title: topic.headline,
      category_id: cat?.id || f.category_id,
      seo_keywords: topic.search_phrase || f.seo_keywords,
    }));
  };

  const generateDraft = async () => {
    if (!aiTopic.trim()) {
      setAiError('Enter a topic or brief first');
      return;
    }
    setAiGenerating(true);
    setAiError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        setAiError('You must be signed in as an admin to do this');
        return;
      }

      // Deployed on Supabase under the dashboard-assigned name "quick-task"
      // (its URL slug is fixed regardless of the display "Name" field).
      const apiUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/quick-task`;
      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ topic: aiTopic, notes: aiNotes || undefined, brief: selectedPlan ? briefFor(selectedPlan) : undefined }),
      });

      let data: { error?: string; draft?: Record<string, string> };
      try {
        data = await response.json();
      } catch {
        throw new Error(`Server returned an unexpected response (status ${response.status}). Check the function's logs in Supabase.`);
      }

      if (!response.ok || !data.draft) {
        throw new Error(data.error || `Failed to generate draft (status ${response.status}, no error detail returned).`);
      }

      const draft = data.draft;
      // A planned topic keeps its planned headline, category and search
      // phrase; the AI's own suggestions fill only what the plan leaves open.
      const matchedCategory =
        (selectedPlan && categories.find((c) => c.name.toLowerCase() === (selectedPlan.category || '').toLowerCase())) ||
        categories.find((c) => c.name.toLowerCase() === (draft.suggested_category || '').toLowerCase());
      const planPhrase = selectedPlan?.search_phrase?.trim();
      const keywords = planPhrase && !(draft.seo_keywords || '').toLowerCase().includes(planPhrase.toLowerCase())
        ? [planPhrase, draft.seo_keywords].filter(Boolean).join(', ')
        : draft.seo_keywords || '';

      setEditForm({
        title: selectedPlan?.headline || draft.title || '',
        description: draft.description || '',
        content: toEditableHtml(draft.content || ''),
        thumbnail_url: '',
        category_id: matchedCategory?.id || '',
        author_id: '',
        media_type: 'article',
        external_url: '',
        is_featured: false,
        is_trending: false,
        is_pinned: false,
        seo_title: draft.seo_title || '',
        seo_keywords: keywords,
        schedule_at: '',
      });
      setAiGenerated(true);
      if (selectedPlan) markPlanTopic(selectedPlan.plan_key, 'drafting');
    } catch (err: unknown) {
      console.error('Error generating draft:', err);
      const msg = err instanceof Error ? err.message : 'Failed to generate draft';
      setAiError(msg);
    } finally {
      setAiGenerating(false);
    }
  };

  const uploadThumbnail = async (file: File) => {
    setThumbnailUploading(true);
    setThumbnailUploadError(null);
    try {
      const ext = file.name.split('.').pop();
      const fileName = `article-thumbnails/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

      const { error } = await supabase.storage
        .from('media')
        .upload(fileName, file, { cacheControl: '3600', upsert: false });

      if (error) throw new Error(error.message);

      const { data: urlData } = supabase.storage.from('media').getPublicUrl(fileName);
      setEditForm((prev) => ({ ...prev, thumbnail_url: urlData.publicUrl }));
    } catch (err: unknown) {
      console.error('Error uploading thumbnail:', err);
      setThumbnailUploadError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setThumbnailUploading(false);
    }
  };

  // Pasting a YouTube/Vimeo/TikTok link auto-fills the thumbnail (YouTube
  // only, where a predictable thumbnail URL exists) and defaults the
  // category to "Video" — both only when not already set, so it never
  // overwrites something the editor already chose.
  const handleVideoUrlChange = (url: string) => {
    setEditForm((prev) => {
      const next = { ...prev, external_url: url };
      if (!prev.thumbnail_url) {
        const auto = getVideoThumbnail(url);
        if (auto) next.thumbnail_url = auto;
      }
      if (!prev.category_id) {
        const videoCategory = categories.find((c) => c.slug === 'video');
        if (videoCategory) next.category_id = videoCategory.id;
      }
      return next;
    });
  };

  const generateThumbnail = async () => {
    if (!editForm.title.trim()) {
      setThumbnailUploadError('Add a title first so the AI knows what to illustrate.');
      return;
    }
    setThumbnailGenerating(true);
    setThumbnailUploadError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        setThumbnailUploadError('You must be signed in as an admin to do this.');
        return;
      }
      const resp = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/generate-thumbnail`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: editForm.title, description: editForm.description || undefined }),
      });
      let data: { url?: string; error?: string };
      try {
        data = await resp.json();
      } catch {
        throw new Error(`Server returned an unexpected response (status ${resp.status}).`);
      }
      if (!resp.ok || !data.url) {
        throw new Error(data.error || `Failed to generate thumbnail (status ${resp.status}).`);
      }
      setEditForm((prev) => ({ ...prev, thumbnail_url: data.url as string }));
    } catch (err: unknown) {
      console.error('Error generating thumbnail:', err);
      setThumbnailUploadError(err instanceof Error ? err.message : 'Thumbnail generation failed');
    } finally {
      setThumbnailGenerating(false);
    }
  };

  /**
   * Finds a real, topically-matched photo for the article currently being
   * written — the same subject-matching logic fetch-news and enrich-articles
   * already use for imported stories (wildfire, courtroom, nuclear...),
   * exposed here for hand-written articles. Uses Pexels (free, real photos)
   * when PEXELS_API_KEY is configured in Supabase, otherwise falls back to
   * CelebUD's own curated topic pools — never fails outright either way.
   */
  const matchThumbnail = async () => {
    if (!editForm.title.trim()) {
      setThumbnailUploadError('Add a title first so a photo can be matched to it.');
      return;
    }
    setThumbnailMatching(true);
    setThumbnailUploadError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        setThumbnailUploadError('You must be signed in as an admin to do this.');
        return;
      }
      const category = categories.find((c) => c.id === editForm.category_id);
      const resp = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/match-thumbnail`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: editForm.title,
          description: editForm.description || undefined,
          categorySlug: category?.slug,
        }),
      });
      let data: { url?: string; error?: string };
      try {
        data = await resp.json();
      } catch {
        throw new Error(`Server returned an unexpected response (status ${resp.status}).`);
      }
      if (!resp.ok || !data.url) {
        throw new Error(data.error || `Failed to match a photo (status ${resp.status}).`);
      }
      setEditForm((prev) => ({ ...prev, thumbnail_url: data.url as string }));
    } catch (err: unknown) {
      console.error('Error matching thumbnail:', err);
      setThumbnailUploadError(err instanceof Error ? err.message : 'Photo matching failed');
    } finally {
      setThumbnailMatching(false);
    }
  };

  // --- "Suggest angles": CelebUD's own perspective on a rewritten story ---
  // A rewrite of another outlet's report adds nothing new on its own. These
  // are three reader-focused perspectives (what the story means for
  // Nigerians at home, the diaspora, newcomers, families…) proposed by AI
  // for the editor to choose, adjust and publish by saving.
  type Angle = { label: string; heading: string; html: string };
  const [angles, setAngles] = useState<Angle[] | null>(null);
  const [anglesLoading, setAnglesLoading] = useState(false);
  const [anglesError, setAnglesError] = useState<string | null>(null);
  const [angleNote, setAngleNote] = useState('');
  const [insertedAngle, setInsertedAngle] = useState<string | null>(null);

  useEffect(() => {
    setAngles(null);
    setAnglesError(null);
    setAngleNote('');
    setInsertedAngle(null);
  }, [editingArticle?.id]);

  const suggestAngles = async () => {
    setAnglesLoading(true);
    setAnglesError(null);
    setInsertedAngle(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('You must be signed in as an admin to do this.');
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/suggest-angles`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: editForm.title, content: editForm.content, note: angleNote }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || `Request failed (${res.status})`);
      setAngles(data.angles as Angle[]);
    } catch (err) {
      setAnglesError(err instanceof Error ? err.message : 'Could not suggest angles');
    } finally {
      setAnglesLoading(false);
    }
  };

  const insertAngle = (angle: Angle) => {
    const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const heading = `<h2>${esc(angle.heading)}</h2>`;
    const section = `${heading}${angle.html}`;
    // Never the same angle twice: a second click (or a double-click) on
    // "Insert" used to paste the whole section again.
    if ((editForm.content || '').includes(heading)) {
      setInsertedAngle(angle.label);
      return;
    }
    setEditForm((f) => {
      const body = f.content || '';
      if (body.includes(heading)) return f;
      // Before the Q&A block if there is one (so the reading order stays
      // sections, then questions, then conclusion), else before the
      // conclusion, else before the closing disclaimer rule, else at the end.
      const at = [/<h2>[^<]*(?:questions and answers|frequently asked|FAQ)/i, /<h2>\s*Conclusion/i, /<hr\b/i]
        .map((re) => body.search(re))
        .find((i) => i >= 0);
      const content = at === undefined ? body + section : body.slice(0, at) + section + body.slice(at);
      return { ...f, content };
    });
    setInsertedAngle(angle.label);
  };

  // Matches the "[Suggested image: ...]" placeholder paragraphs the AI
  // drafter leaves in the body where it couldn't invent a real photo.
  const SUGGESTED_IMAGE_RE = /<p>\s*<em>\s*\[Suggested image:\s*([^\]]*)\]\s*<\/em>\s*<\/p>/gi;

  const suggestedImageCount = useMemo(
    () => [...editForm.content.matchAll(SUGGESTED_IMAGE_RE)].length,
    [editForm.content]
  );

  const fillSuggestedImages = async () => {
    const matches = [...editForm.content.matchAll(SUGGESTED_IMAGE_RE)];
    if (matches.length === 0) return;

    setIllustrating(true);
    setIllustrateError(null);
    setIllustrateProgress({ done: 0, total: matches.length });

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        setIllustrateError('You must be signed in as an admin to do this.');
        return;
      }

      const results: (string | null)[] = [];
      for (let i = 0; i < matches.length; i++) {
        const desc = matches[i][1].trim();
        try {
          const resp = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/generate-thumbnail`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ imagePrompt: desc }),
          });
          const data: { url?: string; error?: string } = await resp.json();
          if (!resp.ok || !data.url) throw new Error(data.error || `status ${resp.status}`);
          results.push(data.url);
        } catch (err) {
          console.error('Inline image generation failed for suggestion:', desc, err);
          results.push(null);
        }
        setIllustrateProgress({ done: i + 1, total: matches.length });
      }

      let idx = 0;
      const updatedContent = editForm.content.replace(SUGGESTED_IMAGE_RE, (fullMatch, desc: string) => {
        const url = results[idx];
        idx++;
        if (!url) return fullMatch; // leave the text suggestion in place if this one failed
        const alt = desc.trim().replace(/"/g, '&quot;');
        return `<img src="${url}" alt="${alt}" class="rounded-lg max-w-full h-auto my-4" />`;
      });
      setEditForm((f) => ({ ...f, content: updatedContent }));

      const failures = results.filter((r) => r === null).length;
      if (failures > 0) {
        setIllustrateError(`${failures} of ${matches.length} image${matches.length === 1 ? '' : 's'} could not be generated — the text suggestion was left in place for those.`);
      }
    } finally {
      setIllustrating(false);
      setIllustrateProgress(null);
    }
  };

  // Sends the article body to the sub-editor pass (newsroom-ai, action
  // house_style), which rewrites only the sentences flagged as AI-written.
  // Quotations are left exactly as they are.
  const fixHouseStyle = async (): Promise<string | null> => {
    setSaving(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('You must be signed in as an admin to do this.');
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/newsroom-ai`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'house_style', html: editForm.content || '' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || `Request failed (${res.status})`);
      const html = String(data.html || '');
      setEditForm((f) => ({ ...f, content: html }));
      return html;
    } catch (err) {
      alert(`Could not rewrite automatically: ${err instanceof Error ? err.message : 'unknown error'}. Edit the flagged sentences by hand, or save anyway.`);
      return null;
    } finally {
      setSaving(false);
    }
  };

  // In-text links to related CelebUD originals (newsroom-ai, action
  // internal_links). The model only picks phrases already in the article and
  // which existing original to link; the server checks every pick.
  type AddedLink = { url: string; title: string; anchor: string };
  const [linking, setLinking] = useState(false);
  const [linksNote, setLinksNote] = useState<string | null>(null);
  useEffect(() => { setLinksNote(null); }, [editingArticle?.id]);
  const hasInternalLink = (html: string) =>
    /href="(?:https?:\/\/(?:www\.)?celebud\.com)?\/article\//i.test(html || '');

  const requestInternalLinks = async (html: string): Promise<{ html: string; added: AddedLink[] }> => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('You must be signed in as an admin to do this.');
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/newsroom-ai`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'internal_links', html, title: editForm.title, id: editingArticle?.id }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.error || `Request failed (${res.status})`);
    return { html: data.html as string, added: (data.added || []) as AddedLink[] };
  };

  const describeLinks = (added: AddedLink[]) =>
    added.map((l) => `“${l.anchor}” → ${l.title}`).join('\n');

  const linkRelatedArticles = async () => {
    setLinking(true);
    setLinksNote(null);
    try {
      const linked = await requestInternalLinks(editForm.content || '');
      if (linked.added.length === 0) {
        setLinksNote('No good matches: none of your published originals fits a phrase in this article well enough to link.');
      } else {
        setEditForm((f) => ({ ...f, content: linked.html }));
        setLinksNote(`Added ${linked.added.length} link${linked.added.length === 1 ? '' : 's'}: ${linked.added.map((l) => `“${l.anchor}” → ${l.title}`).join('; ')}. Check them, then Save.`);
      }
    } catch (err) {
      setLinksNote(`Could not add links: ${err instanceof Error ? err.message : 'unknown error'}`);
    } finally {
      setLinking(false);
    }
  };

  const saveArticle = async () => {
    if (!editingArticle && !isCreatingNew) return;
    if (editForm.content.includes('upload.pending.invalid')) {
      alert('A photo or video is still uploading into the article. Wait until it appears, then save again.');
      return;
    }
    // House-style check: before saving, catch wording that reads as
    // machine-written, whatever produced it (a drafting tool, pasted text or
    // the editor's own typing). The editor can have those sentences
    // rewritten in one click, or save anyway.
    let bodyHtml = editForm.content || '';
    const aiTells = findAiTells(bodyHtml);
    if (aiTells.length > 0) {
      const fixNow = window.confirm(
        `This article contains wording that reads as AI-written:\n\n• ${aiTells.slice(0, 12).join('\n• ')}\n\n` +
          'Press OK to have just those sentences rewritten in plain English now (you can read the result before saving).\n' +
          'Press Cancel for other options.'
      );
      if (fixNow) {
        // Rewrite, then carry straight on with the save: the editor should
        // never be sent round in a loop by the same warning.
        const rewritten = await fixHouseStyle();
        if (rewritten === null) return;
        const still = findAiTells(rewritten);
        if (still.length > 0) {
          if (!window.confirm(
            `Rewrote what it could. ${still.length} phrase(s) still read as AI-written:\n\n• ${still.slice(0, 8).join('\n• ')}\n\n` +
              'OK = save and publish anyway. Cancel = go back and edit them by hand.'
          )) return;
        } else if (!window.confirm('Done: the flagged sentences have been rewritten in plain English.\n\nOK = save now. Cancel = read the changes first, then press Save again.')) {
          return;
        }
        bodyHtml = rewritten;
      } else if (!window.confirm('Save anyway with this wording?\n\nOK = save as it is. Cancel = go back and edit.')) return;
    }
    setSaving(true);
    setPublishBlockedBy(null);
    try {
      const slug = editForm.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '')
        .slice(0, 180);

      const isManual = isCreatingNew ? true : (editingArticle?.is_manual ?? false);

      // Gated on WHO IS SAVING, not on is_manual alone. Reporters get the
      // same is_admin access the owner has (that's what lets them use this
      // page), so is_admin can't tell them apart — but reporter_applications
      // can. This is a deliberate editorial decision, not a formatting rule:
      // the owner's own work — Editorial AI drafts, direct edits, rewriting
      // a reporter's draft personally — is never blocked, on any byline,
      // through any tool. isReporterAccount === null (still resolving) is
      // treated as "not a reporter" so nothing is ever blocked prematurely.
      const applyGate = isManual && isReporterAccount === true;

      // Real example that made this necessary: a reporter's "Future of
      // Nigerian Technology" was pasted straight from Word (148KB of Office
      // markup, zero <h2> sections, no disclaimer) and published exactly as
      // pasted. Fetched/AI-rewritten articles are separately exempt: they
      // already pass their own 800-word + real-photo gate and are generated
      // with this structure built in.
      const compliance = applyGate
        ? checkArticleCompliance(bodyHtml, { isPinned: editForm.is_pinned, description: editForm.description || '' })
        : null;
      const willPublish = !compliance || compliance.passed;

      // Scheduled publishing: a future date/time keeps the article hidden
      // and the database publishes it at that moment (cron job
      // publish-scheduled-articles, every minute). A save that fails the
      // structure gate is never scheduled — it must be fixed first.
      const scheduleAt = editForm.schedule_at ? new Date(editForm.schedule_at) : null;
      if (scheduleAt && Number.isNaN(scheduleAt.getTime())) throw new Error('The scheduled date/time is not valid.');
      if (scheduleAt && scheduleAt.getTime() <= Date.now() + 60_000) {
        alert('The scheduled time has to be at least a couple of minutes from now. Clear it to publish immediately.');
        return;
      }
      const scheduleIso = scheduleAt && willPublish ? scheduleAt.toISOString() : null;

      if (compliance && !compliance.passed) {
        setPublishBlockedBy(compliance.violations.filter((v) => v.severity === 'blocking'));
      }

      // Originals get in-text links to related CelebUD originals
      // automatically the first time they are saved without any. If the
      // linking step fails for any reason, the article saves as written.
      let content = bodyHtml;
      let autoLinked: AddedLink[] = [];
      if (isManual && content && !hasInternalLink(content)) {
        try {
          const linked = await requestInternalLinks(content);
          if (linked.added.length > 0) {
            content = linked.html;
            autoLinked = linked.added;
            setEditForm((f) => ({ ...f, content }));
          }
        } catch (e) {
          console.warn('Internal links skipped:', e);
        }
      }

      const payload = {
        title: editForm.title,
        slug,
        description: editForm.description || null,
        content: content || null,
        thumbnail_url: editForm.thumbnail_url || null,
        category_id: editForm.category_id || null,
        author_id: editForm.author_id || null,
        // Who actually saved this — separate from author_id, which is just
        // the byline. This is what lets future audits, and the gate above,
        // tell a reporter's own save apart from the owner fixing something
        // under any byline.
        saved_by: user?.id || null,
        author_bio_snapshot: articleBioForm.bio || null,
        author_disclaimer_snapshot: articleBioForm.disclaimer || null,
        media_type: editForm.media_type,
        external_url: editForm.external_url || null,
        is_featured: editForm.is_pinned ? true : editForm.is_featured,
        is_pinned: editForm.is_pinned,
        is_trending: editForm.is_trending,
        seo_title: editForm.seo_title || null,
        seo_keywords: editForm.seo_keywords || null,
        // Only a brand-new article (created here from scratch) is newsroom
        // work. Editing an EXISTING fetched article — fixing its thumbnail,
        // a typo — must not flip this on: is_manual also hides an article
        // from the thin-content cleanup and the rewrite pipeline, so forcing
        // it true on every save was silently protecting fetched junk from
        // ever being cleaned up or properly rewritten just because someone
        // opened it and touched one field. Preserve whatever it already was.
        is_manual: isManual,
        enriched_at: new Date().toISOString(),
        // Saving is always a deliberate editorial decision to make this
        // live — UNLESS it fails the structure gate above, in which case it
        // saves (nothing is lost) but stays hidden until fixed, the same
        // is_published mechanism already used to hold back fetched teasers.
        is_published: willPublish && !scheduleIso,
        scheduled_publish_at: scheduleIso,
        ...(scheduleIso ? { published_at: scheduleIso } : {}),
      };

      const { data: savedRow, error } = editingArticle
        ? await supabase.from('media_content').update(payload).eq('id', editingArticle.id).select('id').maybeSingle()
        : await supabase.from('media_content').insert(payload).select('id').maybeSingle();

      if (error) throw error;

      // Tie the saved article back to the planned topic it came from.
      if (selectedPlan && savedRow?.id) {
        markPlanTopic(selectedPlan.plan_key, payload.is_published ? 'published' : 'drafting', savedRow.id);
      }

      // A blocked save stays open with the violation list visible, so it
      // reads as "fix these and try again" rather than a normal success.
      if (compliance && !compliance.passed) {
        // The row now exists (saved, just hidden) — switch a brand-new
        // article into edit mode so retrying updates that same draft
        // instead of inserting a second copy on every attempt.
        if (!editingArticle && savedRow?.id) {
          setIsCreatingNew(false);
          setEditingArticle({ ...(editingArticle as Article | null), id: savedRow.id, is_manual: isManual } as Article);
        }
        await fetchArticles();
        return;
      }

      setEditingArticle(null);
      setIsCreatingNew(false);
      fetchArticles();
      if (scheduleIso) {
        alert(`Scheduled. It will go live on ${fmtWhen(scheduleIso)} your time (${fmtWhen(scheduleIso, 'Africa/Lagos')} in Lagos). It stays hidden until then.`);
      }
      if (autoLinked.length > 0) {
        alert(
          `Saved. CelebUD added ${autoLinked.length} link${autoLinked.length === 1 ? '' : 's'} to related articles:\n\n${describeLinks(autoLinked)}\n\n` +
            'Open the article again if you want to change or remove any of them.'
        );
      }
    } catch (err: unknown) {
      console.error('Error saving article:', err);
      const msg = err instanceof Error ? err.message
        : (err as { message?: string })?.message ?? JSON.stringify(err);
      alert(`Failed to save article: ${msg}`);
    } finally {
      setSaving(false);
    }
  };

  const deleteArticle = async (id: string) => {
    try {
      // .select() is required to detect a silent no-op: if a row-level
      // security policy blocks the delete, Supabase returns success with
      // zero rows affected and NO error — without this, that looked
      // identical to a real delete and the article just reappeared.
      const { data, error } = await supabase
        .from('media_content')
        .delete()
        .eq('id', id)
        .select('id');

      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error(
          'Nothing was deleted — you may not have permission, or a database policy is blocking it.'
        );
      }
      setDeleteConfirmId(null);
      fetchArticles();
    } catch (err) {
      console.error('Error deleting article:', err);
      alert(err instanceof Error ? err.message : 'Failed to delete article.');
    }
  };

  /**
   * Pins or unpins the selected articles.
   *
   * Pinning makes an article permanent on the site: the nightly
   * update_trending_featured_flags() job may not un-feature it, and it appears
   * in the public Originals collection. Pinning implies featured, matching the
   * safety net in the database function.
   *
   * Use it selectively — pinning everything would make "featured" meaningless
   * and clutter the homepage.
   */
  const bulkSetPinned = async (pinned: boolean) => {
    const ids = [...selectedArticles];
    if (ids.length === 0) return;

    if (pinned && !confirm(
      `Pin ${ids.length} article${ids.length === 1 ? '' : 's'} permanently?\n\n` +
      `They will stay featured on the site and appear in CelebUD Originals ` +
      `until you unpin, archive or delete them. Nothing automatic can remove them.`
    )) return;

    setBulkWorking(true);
    setBulkProgress({ done: 0, total: ids.length, results: [] });
    const results: string[] = [];
    let done = 0;

    const payload = pinned
      ? { is_pinned: true, is_featured: true, last_featured_at: new Date().toISOString() }
      : { is_pinned: false };

    // Chunked so a long selection cannot time out mid-way.
    const CHUNK = 50;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const { error } = await supabase.from('media_content').update(payload).in('id', chunk);
      results.push(
        error
          ? `FAILED (${chunk.length}): ${error.message}`
          : `${pinned ? 'Pinned' : 'Unpinned'} ${chunk.length}`
      );
      done += chunk.length;
      setBulkProgress({ done, total: ids.length, results: [...results] });
    }

    setBulkWorking(false);
    setSelectedArticles(new Set());
    await fetchArticles();
  };

  /**
   * Moves the selected articles into media_content_archive and removes them
   * from the live site. Fully reversible from Admin -> Recovery, which is why
   * this is the default bulk action rather than deletion.
   */
  const bulkArchive = async () => {
    const ids = [...selectedArticles];
    if (ids.length === 0) return;
    if (!confirm(
      `Archive ${ids.length} article${ids.length === 1 ? '' : 's'}?\n\n` +
      `They will come off the site but stay fully recoverable from ` +
      `Admin → Recovery. Nothing is permanently lost.`
    )) return;

    setBulkWorking(true);
    setBulkProgress({ done: 0, total: ids.length, results: [] });
    const results: string[] = [];
    let done = 0;

    for (const id of ids) {
      const article = articles.find((a) => a.id === id);
      try {
        // Copy the full row across first, then remove the original — if the
        // copy fails we must not delete anything.
        const { data: row, error: readErr } = await supabase
          .from('media_content').select('*').eq('id', id).maybeSingle();
        if (readErr || !row) throw new Error(readErr?.message || 'could not read article');

        const { error: copyErr } = await supabase
          .from('media_content_archive')
          .upsert({ ...row, archived_at: new Date().toISOString() });
        if (copyErr) throw new Error(`archive copy failed: ${copyErr.message}`);

        // .select() detects a silent no-op: an RLS policy blocking the
        // delete returns success with zero rows and no error otherwise —
        // which would report "Archived" while the article stays live too.
        const { data: delRow, error: delErr } = await supabase
          .from('media_content').delete().eq('id', id).select('id');
        if (delErr) throw new Error(`removal failed: ${delErr.message}`);
        if (!delRow || delRow.length === 0) {
          throw new Error('copied to archive, but removal from the live site was blocked — still visible on the site');
        }

        results.push(`Archived: ${article?.title?.slice(0, 50) || id}`);
      } catch (err) {
        results.push(`FAILED: ${article?.title?.slice(0, 40) || id} — ${err instanceof Error ? err.message : 'error'}`);
      }
      done++;
      setBulkProgress({ done, total: ids.length, results: [...results] });
    }

    setBulkWorking(false);
    setSelectedArticles(new Set());
    await fetchArticles();
  };

  /**
   * Permanent deletion with no archive copy. Requires typing DELETE, because
   * unlike archiving there is no way back from this.
   */
  const bulkDelete = async () => {
    const ids = [...selectedArticles];
    if (ids.length === 0) return;

    const typed = prompt(
      `PERMANENTLY DELETE ${ids.length} article${ids.length === 1 ? '' : 's'}?\n\n` +
      `This cannot be undone and leaves no archive copy. ` +
      `If you might want them back, cancel and use Archive instead.\n\n` +
      `Type DELETE to confirm:`
    );
    if (typed !== 'DELETE') return;

    setBulkWorking(true);
    setBulkProgress({ done: 0, total: ids.length, results: [] });
    const results: string[] = [];
    let done = 0;

    // Deleted in chunks so one long list cannot time out mid-way.
    const CHUNK = 25;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      // .select() detects a silent no-op: an RLS policy blocking the delete
      // returns success with zero rows and no error otherwise.
      const { data, error } = await supabase.from('media_content').delete().in('id', chunk).select('id');
      const deletedCount = data?.length ?? 0;
      results.push(
        error
          ? `FAILED (${chunk.length}): ${error.message}`
          : deletedCount === 0
            ? `FAILED (${chunk.length}): nothing deleted — a database policy may be blocking it`
            : deletedCount < chunk.length
              ? `Deleted ${deletedCount} of ${chunk.length} (rest blocked)`
              : `Deleted ${deletedCount}`
      );
      done += chunk.length;
      setBulkProgress({ done, total: ids.length, results: [...results] });
    }

    setBulkWorking(false);
    setSelectedArticles(new Set());
    await fetchArticles();
  };

  // Search and category filtering now both happen server-side in
  // fetchArticles, across the whole table — `articles` already reflects the
  // current search/category/page. No client-side re-filter needed.
  const filteredArticles = articles;

  const toggleSelect = (id: string) => {
    setSelectedArticles(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedArticles.size === filteredArticles.length) {
      setSelectedArticles(new Set());
    } else {
      setSelectedArticles(new Set(filteredArticles.map(a => a.id)));
    }
  };

  const copyForWhatsApp = (article: Article) => {
    const url = `https://www.celebud.com/article/${article.id}`;
    const text = `*${article.title}*\n\n${article.description ? article.description.slice(0, 200) + (article.description.length > 200 ? '...' : '') : ''}\n\nRead more: ${url}\n\n#CelebUD #News`;
    navigator.clipboard.writeText(text);
    setCopiedId(article.id);
    setTimeout(() => setCopiedId(null), 3000);
  };

  const pushSingleArticle = async (article: Article) => {
    setSharePosting(true);
    setShareResult(null);
    try {
      const summary = await queueShareRequest(article);
      setShareResult(summary);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setShareResult('Error: ' + msg);
    } finally {
      setSharePosting(false);
    }
  };

  const sendBreakingNewsPush = async (article: Article) => {
    setNotifyingId(article.id);
    setNotifyResult(null);
    try {
      const { data, error } = await supabase.functions.invoke('send-push-notification', {
        body: {
          title: article.title,
          body: article.description || 'Read the full story on CelebUD.',
          url: `/article/${article.id}`,
          image: article.thumbnail_url || undefined,
          category_id: article.category_id || undefined,
        },
      });
      if (error) throw error;
      setNotifyResult(`Sent to ${data?.sent ?? 0} subscriber${data?.sent === 1 ? '' : 's'}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setNotifyResult('Error: ' + msg);
    } finally {
      setNotifyingId(null);
      setTimeout(() => setNotifyResult(null), 4000);
    }
  };

  const bulkPushToChannels = async () => {
    if (selectedArticles.size === 0) return;
    setBulkPosting(true);
    const ids = Array.from(selectedArticles);
    setBulkProgress({ done: 0, total: ids.length, results: [] });

    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const article = articles.find(a => a.id === id);
      const title = article?.title.slice(0, 40) + (article && article.title.length > 40 ? '...' : '') || id;
      try {
        if (!article) throw new Error('Article not loaded');
        await queueShareRequest(article);
        setBulkProgress(prev => ({
          done: i + 1,
          total: ids.length,
          results: [...(prev?.results || []), `${title}: Posted`],
        }));
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message.slice(0, 60) : 'Error';
        setBulkProgress(prev => ({
          done: i + 1,
          total: ids.length,
          results: [...(prev?.results || []), `${title}: ${msg}`],
        }));
      }
    }

    setBulkPosting(false);
  };

  if (!profile?.is_admin) {
    return (
      <div className="text-center py-12">
        <p className="text-gray-500">Access denied. Admin privileges required.</p>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto p-6">
      {notifyResult && (
        <div
          className={`fixed top-6 right-6 z-50 px-4 py-3 rounded-lg shadow-lg text-sm font-medium ${
            notifyResult.startsWith('Error') ? 'bg-red-600 text-white' : 'bg-gray-900 text-white'
          }`}
        >
          {notifyResult}
        </div>
      )}
      <div className="mb-8 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-gray-900 mb-2">Article Management</h1>
          <p className="text-gray-600">Manage, edit, and recategorize articles across your platform</p>
        </div>
        <button
          onClick={openNewArticle}
          className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors flex-shrink-0"
        >
          <Plus className="w-4 h-4" />
          New Article
        </button>
      </div>

      {/* Stats Overview */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
        <div className="bg-white rounded-lg shadow p-6">
          <p className="text-sm font-medium text-gray-600">
            {searchTerm || selectedCategory !== 'all' ? 'Matching Articles' : 'Total Articles'}
          </p>
          <p className="text-2xl font-bold text-gray-900 mt-2">
            {totalArticleCount !== null ? totalArticleCount.toLocaleString() : '—'}
          </p>
        </div>
        <div className="bg-white rounded-lg shadow p-6">
          <p className="text-sm font-medium text-gray-600">Categories</p>
          <p className="text-2xl font-bold text-gray-900 mt-2">{categories.length}</p>
        </div>
        <div className="bg-white rounded-lg shadow p-6">
          <p className="text-sm font-medium text-gray-600">Total Views</p>
          <p className="text-2xl font-bold text-gray-900 mt-2">
            {articles.reduce((sum, a) => sum + (a.views_count || 0), 0).toLocaleString()}
          </p>
        </div>
        <div className="bg-white rounded-lg shadow p-6">
          <p className="text-sm font-medium text-gray-600">Total Comments</p>
          <p className="text-2xl font-bold text-gray-900 mt-2">
            {articles.reduce((sum, a) => sum + (a.comments_count || 0), 0).toLocaleString()}
          </p>
        </div>
      </div>

      {/* Broken pictures: articles still pointing at a publisher's own image
          server. They load for us but 403 for readers, showing a broken icon. */}
      <div className="bg-white rounded-lg shadow p-6 mb-8 border border-gray-200">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
              <ImageIcon className="w-5 h-5 text-indigo-600" />
              Fix article pictures
            </h2>
            <p className="text-sm text-gray-600 mt-1">
              Fixes two problems in one go. <strong>Broken pictures</strong> — the publisher's
              photo loaded straight from their server, which they block, so readers see a broken
              image. <strong>Duplicate pictures</strong> — the old generic category photos, which
              is why unrelated articles kept showing the same image. Each article gets its own
              real photo of its actual subject. An article is only ever unpublished if its picture
              is genuinely broken and nothing can replace it — and never a <strong>pinned</strong>{' '}
              one; those get reported for you to add a photo by hand instead, since pinning is a
              deliberate editorial decision this tool shouldn't override on its own.
            </p>
            <p className="text-xs text-gray-400 mt-2">
              A large archive takes several runs — the free photo service limits how many
              lookups are allowed per hour. Progress is saved each time.
            </p>
          </div>
          <button
            onClick={repairThumbnails}
            disabled={repairingThumbs}
            className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 transition-colors disabled:opacity-50 flex-shrink-0"
          >
            {repairingThumbs
              ? <><RefreshCw className="w-4 h-4 animate-spin" /> Repairing…</>
              : <><ImageIcon className="w-4 h-4" /> Fix pictures</>}
          </button>
        </div>
        {repairResult && (
          <p className={`mt-3 text-sm ${repairResult.startsWith('Error') ? 'text-red-700' : 'text-gray-700'}`}>
            {repairResult}
          </p>
        )}
      </div>

      {/* One-time repair, now covering two distinct causes of wrongly-hidden
          articles: (1) the first version of the compliance gate applied the
          informational-guide template to pinned tribute/celebration pieces
          and wrongly unpublished 62 of them; (2) several guide articles were
          saved before paste-time sanitizing existed and still carry their
          full Word clipboard payload (a <style> block, an <xml> block of
          Office config elements) — the visible article underneath was
          already compliant, only the invisible cruft tripped the gate. */}
      <div className="bg-emerald-50 rounded-lg shadow p-6 mb-8 border border-emerald-200">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-emerald-900 flex items-center gap-2">
              <RefreshCw className="w-5 h-5 text-emerald-700" />
              Restore wrongly-hidden articles
            </h2>
            <p className="text-sm text-emerald-800 mt-1">
              Re-checks every currently-hidden article against the corrected rule and republishes
              anything that now passes. If an article only fails because of leftover Word/Docs
              paste formatting (invisible on the page but still in the stored HTML), that
              formatting is cleaned out first — the visible article itself is not changed. An
              article that's still genuinely incomplete (missing sections, no readable content)
              stays hidden and is listed by name.
            </p>
          </div>
          <button
            onClick={repairWrongfulUnpublish}
            disabled={repairingUnpublish}
            className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors disabled:opacity-50 flex-shrink-0"
          >
            {repairingUnpublish
              ? <><RefreshCw className="w-4 h-4 animate-spin" /> Restoring…</>
              : <><RefreshCw className="w-4 h-4" /> Restore now</>}
          </button>
        </div>
        {repairUnpublishResult && (
          <p className={`mt-3 text-sm ${repairUnpublishResult.startsWith('Error') ? 'text-red-700' : 'text-emerald-900'}`}>
            {repairUnpublishResult}
          </p>
        )}
      </div>

      {/* One-time cleanup: copying an image straight out of Gemini, ChatGPT
          or another AI tool inserts a blob: URL that only ever resolves in
          that tool's own tab — permanently broken for every reader. Fixed
          at the source (paste and drag-drop) for new content; this removes
          it from anything saved before that fix. */}
      <div className="bg-white rounded-lg shadow p-6 mb-8 border border-gray-200">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
              <ImageIcon className="w-5 h-5 text-amber-600" />
              Fix broken inline images
            </h2>
            <p className="text-sm text-gray-600 mt-1">
              Copying an image straight out of Gemini, ChatGPT or another AI tool's page inserts a
              link that only works inside that tool's own browser tab — never for a reader. This
              finds and removes any of those (they show as a broken icon with stray text like
              ", AI generated" next to it) from inside article text. Nothing else in the article
              changes; add a real photo back in afterward using the toolbar's image button.
            </p>
          </div>
          <button
            onClick={repairBrokenInlineImages}
            disabled={repairingBrokenImages}
            className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-amber-600 rounded-lg hover:bg-amber-700 transition-colors disabled:opacity-50 flex-shrink-0"
          >
            {repairingBrokenImages
              ? <><RefreshCw className="w-4 h-4 animate-spin" /> Scanning…</>
              : <><ImageIcon className="w-4 h-4" /> Fix broken images</>}
          </button>
        </div>
        {repairBrokenImagesResult && (
          <p className={`mt-3 text-sm ${repairBrokenImagesResult.startsWith('Error') ? 'text-red-700' : 'text-gray-700'}`}>
            {repairBrokenImagesResult}
          </p>
        )}
      </div>

      {/* House-style compliance: 4-6 <h2> sections, a Q&A block, a
          disclaimer, no Word/Docs paste junk. Enforced automatically on
          every new save; this sweeps what already published before that
          existed — real example: an article pasted straight from Word,
          148KB of Office markup, zero section headings, went live exactly
          as pasted. */}
      <div className="bg-white rounded-lg shadow p-6 mb-8 border border-gray-200">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
              <FileText className="w-5 h-5 text-rose-600" />
              Check article standards
            </h2>
            <p className="text-sm text-gray-600 mt-1">
              Checks every article a reporter has submitted against the house structure — section
              headings, a Q&amp;A block, a disclaimer, and no leftover Word/Docs paste formatting.
              Anything that fails is unpublished (saved, just hidden) so you can find and rewrite
              it here. Your own writing is never affected, on any byline — this only looks at
              what a reporter account actually saved. Fetched and AI-rewritten articles aren't
              affected either; they already go through their own quality gate.
            </p>
          </div>
          <button
            onClick={auditCompliance}
            disabled={auditingCompliance}
            className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-rose-600 rounded-lg hover:bg-rose-700 transition-colors disabled:opacity-50 flex-shrink-0"
          >
            {auditingCompliance
              ? <><RefreshCw className="w-4 h-4 animate-spin" /> Checking…</>
              : <><FileText className="w-4 h-4" /> Check standards</>}
          </button>
        </div>
        {complianceAuditResult && (
          <p className={`mt-3 text-sm ${complianceAuditResult.startsWith('Error') ? 'text-red-700' : 'text-gray-700'}`}>
            {complianceAuditResult}
          </p>
        )}
      </div>

      {/* Two things share this flag: fetched teasers awaiting an AI rewrite,
          and reporter drafts that failed the house structure check — this
          is where an admin finds and clears either kind of backlog. */}
      {!!unpublishedCount && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 mb-8 flex items-center justify-between gap-4 flex-wrap">
          <p className="text-sm text-amber-900">
            <strong>{unpublishedCount.toLocaleString()}</strong> article{unpublishedCount === 1 ? '' : 's'} {unpublishedCount === 1 ? 'is' : 'are'} hidden
            from your site and the sitemap — a fetched story, a rewritten draft waiting for your
            angle, or a reporter's draft that needs a fix before it can go live.
          </p>
          <button
            onClick={() => { setShowUnpublishedOnly((v) => !v); setArticlePage(0); }}
            className="text-sm font-semibold text-amber-900 underline hover:no-underline flex-shrink-0"
          >
            {showUnpublishedOnly ? 'Show all articles' : 'Show only these'}
          </button>
        </div>
      )}

      {/* Manual news import — the only way to bring in new articles besides
          the once-daily scheduled run, now that fetch-news requires
          authentication and no longer accepts public/anonymous requests. */}
      <div className="bg-white rounded-lg shadow p-6 mb-8 border border-gray-200">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
              <RefreshCw className="w-5 h-5 text-emerald-600" />
              Fetch news now
            </h2>
            <p className="text-sm text-gray-600 mt-1">
              Runs once automatically every day. Use this to pull fresh articles on demand —
              each run is quality-gated and targets around 30 articles.
            </p>
          </div>
          <button
            onClick={fetchNewsNow}
            disabled={fetchingNews}
            className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-60 transition-colors flex-shrink-0"
          >
            {fetchingNews
              ? <><RefreshCw className="w-4 h-4 animate-spin" /> Fetching…</>
              : <><RefreshCw className="w-4 h-4" /> Fetch news now</>}
          </button>
        </div>
        {fetchNewsResult && (
          <p className="mt-3 text-sm text-gray-700">{fetchNewsResult}</p>
        )}
      </div>

      {/* Rebuild fetched articles into full stories with SEO + thumbnails */}
      <div className="bg-white rounded-lg shadow p-6 mb-8 border border-gray-200">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-blue-600" />
              Rebuild fetched articles
            </h2>
            <p className="text-sm text-gray-600 mt-1">
              Nothing is rewritten automatically, and a rewrite never goes live on its own: it is
              saved as a hidden <strong>Draft</strong>. Open it with Edit, add CelebUD's own angle —
              what the story means for our readers in Nigeria and Canada — and Save to publish.
              Your hand-written articles are never touched.
            </p>

            {enrichQueue !== null && (
              <div className="mt-3 text-sm">
                <div className="flex flex-wrap gap-2 mb-3">
                  {([
                    ['high-value', 'Valuable categories only'],
                    ['all', 'Every category'],
                  ] as Array<['high-value' | 'all', string]>).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setEnrichScope(key)}
                      disabled={enriching}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-full border transition-colors disabled:opacity-60 ${
                        enrichScope === key
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-gray-600 border-gray-200 hover:border-blue-300'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-gray-700">
                  <span className="font-semibold">{enrichQueue.toLocaleString()}</span> article
                  {enrichQueue === 1 ? '' : 's'} left to rebuild — estimated cost{' '}
                  <span className="font-semibold">
                    {/* Measured from real runs, not theoretical token maths.
                        The old $0.005 figure came from a short-article era and
                        badly understated the bill — it showed "$1.07" for work
                        that actually cost far more. */}
                    ${(enrichQueue * (enrichImages ? 0.059 : 0.02)).toFixed(2)}
                  </span>{' '}
                  {enrichImages ? 'with AI images' : 'text and SEO only'}.
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  {enrichScope === 'high-value'
                    ? 'Finance, business, immigration, health, legal, education and politics — where a rewrite holds its value. Sports and celebrity wire stay as short attributed teasers.'
                    : 'Includes sports and celebrity wire stories, which go stale within a day.'}
                </p>
                <label className="mt-2 inline-flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enrichImages}
                    disabled={enriching}
                    onChange={(e) => setEnrichImages(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span className="text-gray-600">
                    Also generate unique AI images for featured and trending stories
                    <span className="text-gray-500"> — about 8x the cost per article</span>
                  </span>
                </label>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {enriching && (
              <button
                onClick={() => { enrichStopRef.current = true; setEnrichStop(true); }}
                disabled={enrichStop}
                className="px-4 py-2.5 text-sm font-semibold text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 disabled:opacity-50 transition-colors"
              >
                {enrichStop ? 'Stopping…' : 'Stop'}
              </button>
            )}
            <button
              onClick={() => runEnrichment(10)}
              disabled={enriching}
              className="px-4 py-2.5 text-sm font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-60 transition-colors"
              title="Rebuild 10 articles and report the exact cost per article"
            >
              Test 10 first
            </button>
            <button
              onClick={() => runEnrichment()}
              disabled={enriching}
              className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-60 transition-colors"
            >
              {enriching
                ? <><RefreshCw className="w-4 h-4 animate-spin" /> Rebuilding…</>
                : <><Sparkles className="w-4 h-4" /> Start rebuild</>}
            </button>
          </div>
        </div>

        {(enrichStatus || enrichError) && (
          <div className="mt-4">
            {enrichError ? (
              <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {enrichError}
              </p>
            ) : (
              <>
                <p className="text-sm text-gray-700">{enrichStatus}</p>
                {enrichRemaining !== null && enrichRemaining > 0 && (
                  <div className="mt-2 h-2 w-full bg-gray-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-500"
                      style={{ width: `${Math.min(100, (enrichDone / Math.max(1, enrichDone + enrichRemaining)) * 100)}%` }}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="bg-white rounded-lg shadow p-6 mb-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
            <input
              type="text"
              placeholder="Search articles..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
          <div className="relative">
            <Filter className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
            <select
              value={selectedCategory}
              onChange={(e) => { setSelectedCategory(e.target.value); setArticlePage(0); }}
              className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent appearance-none"
            >
              <option value="all">All Categories</option>
              <option value="uncategorized">Uncategorized</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Articles List */}
      <div className="bg-white rounded-lg shadow overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 flex justify-between items-center gap-4">
          <div className="flex items-center gap-3">
            <h2 className="text-xl font-semibold text-gray-900">Articles</h2>
            {selectedArticles.size > 0 && (
              <span className="px-2.5 py-0.5 bg-blue-100 text-blue-700 text-xs font-bold rounded-full">
                {selectedArticles.size} selected
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {selectedArticles.size > 0 && (
              <>
                <button
                  onClick={() => setSelectedArticles(new Set())}
                  className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors"
                >
                  <X className="w-3.5 h-3.5" /> Clear
                </button>
                <button
                  onClick={bulkPushToChannels}
                  disabled={bulkPosting}
                  className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-blue-700 rounded-lg hover:from-blue-700 hover:to-blue-800 disabled:opacity-50 transition-all shadow-sm"
                >
                  {bulkPosting
                    ? <><RefreshCw className="w-4 h-4 animate-spin" /> Posting {bulkProgress?.done}/{bulkProgress?.total}...</>
                    : <><Send className="w-4 h-4" /> Push {selectedArticles.size} to Facebook &amp; Telegram</>
                  }
                </button>
                <button
                  onClick={() => bulkSetPinned(true)}
                  disabled={bulkWorking || bulkPosting}
                  title="Keep these on the site permanently and show them in CelebUD Originals"
                  className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-amber-600 rounded-lg hover:bg-amber-700 disabled:opacity-50 transition-colors shadow-sm"
                >
                  <Pin className="w-4 h-4" /> Pin {selectedArticles.size}
                </button>
                <button
                  onClick={() => bulkSetPinned(false)}
                  disabled={bulkWorking || bulkPosting}
                  title="Remove the permanent pin — the article stays on the site but can lose homepage placement after 30 days"
                  className="flex items-center gap-2 px-3 py-2 text-xs font-medium text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 disabled:opacity-50 transition-colors"
                >
                  Unpin
                </button>
                <button
                  onClick={bulkArchive}
                  disabled={bulkWorking || bulkPosting}
                  title="Take these off the site but keep them fully recoverable from Admin → Recovery"
                  className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 disabled:opacity-50 transition-colors"
                >
                  {bulkWorking
                    ? <><RefreshCw className="w-4 h-4 animate-spin" /> {bulkProgress?.done}/{bulkProgress?.total}</>
                    : <><Archive className="w-4 h-4" /> Archive {selectedArticles.size}</>
                  }
                </button>
                <button
                  onClick={bulkDelete}
                  disabled={bulkWorking || bulkPosting}
                  title="Permanent — no archive copy is kept"
                  className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-50 transition-colors"
                >
                  <Trash2 className="w-4 h-4" /> Delete {selectedArticles.size}
                </button>
              </>
            )}
            <button
              onClick={() => fetchArticles()}
              className="flex items-center gap-2 px-4 py-2 text-sm bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
          </div>
        </div>

        {/* Bulk progress log */}
        {bulkProgress && !bulkPosting && (
          <div className="px-6 py-4 bg-gray-50 border-b border-gray-200">
            <div className="flex items-center justify-between mb-2">
              <p className="text-sm font-semibold text-gray-700">Bulk Push Results ({bulkProgress.done}/{bulkProgress.total})</p>
              <button onClick={() => setBulkProgress(null)} className="text-gray-400 hover:text-gray-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1 max-h-40 overflow-y-auto">
              {bulkProgress.results.map((r, i) => (
                <p key={i} className={`text-xs font-mono ${r.includes('Error') ? 'text-red-600' : r.includes('failed') ? 'text-amber-600' : 'text-green-700'}`}>{r}</p>
              ))}
            </div>
          </div>
        )}

        {loading ? (
          <div className="p-12 text-center">
            <RefreshCw className="w-8 h-8 animate-spin text-blue-600 mx-auto mb-4" />
            <p className="text-gray-600">Loading articles...</p>
          </div>
        ) : filteredArticles.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-gray-500">No articles found</p>
          </div>
        ) : (
          <div className="divide-y divide-gray-200">
            {/* Select all row */}
            <div className="px-6 py-2.5 bg-gray-50 flex items-center gap-3 border-b border-gray-100">
              <input
                type="checkbox"
                checked={selectedArticles.size === filteredArticles.length && filteredArticles.length > 0}
                onChange={toggleSelectAll}
                className="w-4 h-4 text-blue-600 rounded border-gray-300 cursor-pointer"
              />
              <span className="text-xs text-gray-500 font-medium">
                {selectedArticles.size === filteredArticles.length && filteredArticles.length > 0 ? 'Deselect all' : 'Select all'}
              </span>
            </div>
            {filteredArticles.map((article) => (
              <div key={article.id} className={`p-6 hover:bg-gray-50 transition-colors ${selectedArticles.has(article.id) ? 'bg-blue-50/60' : ''}`}>
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <input
                      type="checkbox"
                      checked={selectedArticles.has(article.id)}
                      onChange={() => toggleSelect(article.id)}
                      className="w-4 h-4 text-blue-600 rounded border-gray-300 cursor-pointer mt-1 shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                    <h3 className="text-lg font-semibold text-gray-900 mb-2 truncate flex items-center gap-2">
                      {article.media_type === 'video' && (
                        <span className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-blue-700 bg-blue-50 rounded-full flex-shrink-0">
                          <Video className="w-3 h-3" /> Video
                        </span>
                      )}
                      {article.is_pinned && (
                        <span
                          className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-amber-800 bg-amber-100 rounded-full flex-shrink-0"
                          title="Pinned — stays on the site until you unpin or archive it"
                        >
                          <Pin className="w-3 h-3" /> Pinned
                        </span>
                      )}
                      {article.is_published === false && article.scheduled_publish_at ? (
                        <span
                          className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-blue-800 bg-blue-100 rounded-full flex-shrink-0"
                          title={`Goes live automatically: ${fmtWhen(article.scheduled_publish_at, 'Africa/Lagos')} in Lagos`}
                        >
                          <Clock className="w-3 h-3" /> Scheduled · {fmtWhen(article.scheduled_publish_at)}
                        </span>
                      ) : article.is_published === false && (article.external_url && !article.is_manual && article.enriched_at && article.content ? (
                        <span
                          className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-amber-900 bg-amber-100 rounded-full flex-shrink-0"
                          title="Rewritten from a news source. Open with Edit, add CelebUD's own angle, then Save to publish."
                        >
                          Draft — add your angle
                        </span>
                      ) : (
                        <span
                          className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-red-800 bg-red-100 rounded-full flex-shrink-0"
                          title="Hidden from your site and the sitemap"
                        >
                          Unpublished
                        </span>
                      ))}
                      <span className="truncate">{article.title}</span>
                    </h3>

                    <div className="flex flex-wrap items-center gap-4 text-sm text-gray-500 mb-3">
                      <span className="flex items-center gap-1">
                        <Calendar className="w-4 h-4" />
                        {formatDistanceToNow(article.published_at)}
                      </span>
                      <span className="flex items-center gap-1">
                        <Eye className="w-4 h-4" />
                        {article.views_count?.toLocaleString() || 0} views
                      </span>
                      <span>
                        {article.comments_count || 0} comments
                      </span>
                    </div>

                    <div className="flex items-center gap-4">
                      <span className="text-sm font-medium text-gray-700">Category:</span>
                      <RecategorizeArticle
                        articleId={article.id}
                        currentCategoryId={article.category_id || ''}
                        currentCategoryName={article.categories?.name || 'Uncategorized'}
                        onRecategorize={handleRecategorize}
                      />
                    </div>

                    <div className="flex items-center gap-2 mt-2 flex-wrap">
                      <span className="text-sm text-gray-500 font-medium">Author:</span>
                      {assignedId === article.id ? (
                        <span className="flex items-center gap-1 text-xs font-bold text-green-700">
                          <CheckCircle className="w-4 h-4" /> Saved!
                        </span>
                      ) : assigningId === article.id ? (
                        <RefreshCw className="w-4 h-4 animate-spin text-blue-500" />
                      ) : (
                        <>
                          {/* Current author label */}
                          <span className="text-sm font-semibold text-gray-800">
                            {authors.find(a => a.id === article.author_id)?.name ?? <span className="text-red-500 italic">Unassigned</span>}
                          </span>
                          {canApportionArticles ? (
                            <>
                              <span className="text-gray-300 text-xs mx-1">|</span>
                              <span className="text-xs text-gray-400">Assign to:</span>
                              {authors.map(author => {
                                const isCurrent = article.author_id === author.id;
                                return (
                                  <button
                                    key={author.id}
                                    onClick={() => !isCurrent && assignAuthor(article.id, author.id)}
                                    className={authorBtnClass(author.name, isCurrent)}
                                    title={isCurrent ? `Currently: ${author.name}` : `Assign to ${author.name}`}
                                  >
                                    {isCurrent ? `✓ ${author.name.split(' ')[0]}` : author.name.split(' ')[0]}
                                  </button>
                                );
                              })}
                            </>
                          ) : (
                            <span className="text-xs text-gray-400 italic">| Article assignment requires elevated access</span>
                          )}
                        </>
                      )}
                    </div>
                    </div>{/* closes flex-1 min-w-0 content */}
                  </div>{/* closes flex items-start gap-3 checkbox+content wrapper */}

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => { setShareArticle(article); setShareResult(null); }}
                      className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-green-700 bg-green-50 rounded-lg hover:bg-green-100 transition-colors"
                    >
                      <Share2 className="w-4 h-4" />
                      Share
                    </button>
                    <button
                      onClick={() => sendBreakingNewsPush(article)}
                      disabled={notifyingId === article.id}
                      title="Push a breaking-news alert to subscribers"
                      className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-orange-700 bg-orange-50 rounded-lg hover:bg-orange-100 transition-colors disabled:opacity-50"
                    >
                      <Bell className="w-4 h-4" />
                      {notifyingId === article.id ? 'Sending…' : 'Notify'}
                    </button>
                    {article.external_url && !article.is_manual && (
                      <button
                        onClick={() => rewriteOne(article)}
                        disabled={rewritingId === article.id}
                        title="Rewrite just this article with AI (about 2 cents). Nothing else is touched."
                        className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-purple-700 bg-purple-50 rounded-lg hover:bg-purple-100 transition-colors disabled:opacity-50"
                      >
                        {rewritingId === article.id
                          ? <><RefreshCw className="w-4 h-4 animate-spin" /> Rewriting…</>
                          : <><Sparkles className="w-4 h-4" /> Rewrite</>}
                      </button>
                    )}
                    <button
                      onClick={() => openEditor(article)}
                      className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-blue-700 bg-blue-50 rounded-lg hover:bg-blue-100 transition-colors"
                    >
                      <Pencil className="w-4 h-4" />
                      Edit
                    </button>
                    {deleteConfirmId === article.id ? (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => deleteArticle(article.id)}
                          className="px-3 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors"
                        >
                          Confirm
                        </button>
                        <button
                          onClick={() => setDeleteConfirmId(null)}
                          className="px-3 py-2 text-sm font-medium text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setDeleteConfirmId(article.id)}
                        className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-red-700 bg-red-50 rounded-lg hover:bg-red-100 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        {hasMoreArticles && !loading && (
          <div className="p-6 text-center border-t border-gray-100">
            <button
              onClick={() => setArticlePage((p) => p + 1)}
              className="px-6 py-2.5 text-sm font-semibold text-blue-700 bg-blue-50 rounded-lg hover:bg-blue-100 transition-colors"
            >
              Load more articles
            </button>
          </div>
        )}
      </div>

      {/* Edit Modal */}
      {(editingArticle || isCreatingNew) && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-4xl max-h-[90vh] overflow-y-auto shadow-2xl" style={{ ['--rte-sticky-top' as string]: '69px' }}>
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between rounded-t-2xl z-10">
              <h2 className="text-xl font-bold text-gray-900">{editingArticle ? 'Edit Article' : 'New Article'}</h2>
              <button
                onClick={closeEditor}
                className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5">
              {isCreatingNew && (
                <div className="bg-gradient-to-br from-violet-50 to-blue-50 border border-violet-200 rounded-xl p-5">
                  <div className="flex items-center gap-2 mb-3">
                    <Sparkles className="w-5 h-5 text-violet-600" />
                    <h3 className="font-semibold text-gray-900">Generate a draft with AI</h3>
                  </div>
                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-semibold text-violet-800 mb-1">From the content calendar</label>
                      <select
                        value={selectedPlan?.plan_key || ''}
                        onChange={(e) => choosePlanTopic(e.target.value)}
                        className="w-full px-3 py-2.5 border border-violet-200 rounded-lg bg-white text-sm focus:ring-2 focus:ring-violet-500"
                      >
                        <option value="">{planLoading ? 'Loading planned topics…' : planTopics.length ? `Choose a planned topic (${planTopics.length})…` : 'No planned topics'}</option>
                        {planTopics.map((t) => (
                          <option key={t.plan_key} value={t.plan_key}>
                            {t.plan_date} {t.slot || ''} · {t.category} · {t.headline}{t.status === 'drafting' ? ' (draft started)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    {selectedPlan && (
                      <div className="rounded-lg border border-violet-200 bg-white p-3 text-sm text-gray-700 space-y-1.5">
                        <p><span className="font-semibold">Audience:</span> {selectedPlan.audience} · <span className="font-semibold">Format:</span> {selectedPlan.format} · <span className="font-semibold">Category:</span> {selectedPlan.category}</p>
                        <p><span className="font-semibold">Angle:</span> {selectedPlan.angle}</p>
                        {selectedPlan.outline?.length > 0 && (
                          <div>
                            <span className="font-semibold">Sections (H2):</span>
                            <ol className="list-decimal ml-5 mt-1">
                              {selectedPlan.outline.map((h) => <li key={h}>{h}</li>)}
                            </ol>
                          </div>
                        )}
                        <p><span className="font-semibold">Original element (you add this):</span> {selectedPlan.original_element}</p>
                        <p><span className="font-semibold">Sources to check:</span> {selectedPlan.sources}</p>
                        <p><span className="font-semibold">Search phrase:</span> {selectedPlan.search_phrase}{selectedPlan.image ? <> · <span className="font-semibold">Image:</span> {selectedPlan.image}</> : null}</p>
                        <p className="text-xs text-gray-500">Title, category and SEO keywords have been filled in. Press Generate draft to write the article to these sections.</p>
                      </div>
                    )}
                    <input
                      type="text"
                      value={aiTopic}
                      onChange={(e) => setAiTopic(e.target.value)}
                      placeholder="Topic or headline, e.g. 'Drake announces surprise Toronto pop-up show'"
                      className="w-full px-4 py-2.5 border border-violet-200 rounded-lg focus:ring-2 focus:ring-violet-500 focus:border-transparent"
                    />
                    <textarea
                      value={aiNotes}
                      onChange={(e) => setAiNotes(e.target.value)}
                      placeholder="Optional: paste research notes, quotes, or specific facts to include"
                      rows={3}
                      className="w-full px-4 py-2.5 border border-violet-200 rounded-lg focus:ring-2 focus:ring-violet-500 focus:border-transparent resize-y text-sm"
                    />
                    <button
                      onClick={generateDraft}
                      disabled={aiGenerating || !aiTopic.trim()}
                      className="flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-violet-600 rounded-lg hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      <Sparkles className="w-4 h-4" />
                      {aiGenerating ? 'Writing draft...' : 'Generate draft'}
                    </button>
                    {aiError && <p className="text-sm text-red-600">{aiError}</p>}
                  </div>
                </div>
              )}

              {aiGenerated && (
                <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                  <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">AI-generated draft — review before publishing</p>
                    <p className="mt-0.5">Check every fact, quote, and name below. Add a thumbnail and pick the right author before saving.</p>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1.5">Content Type</label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditForm((f) => ({ ...f, media_type: 'article' }))}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold border transition-colors ${
                      editForm.media_type === 'article'
                        ? 'bg-blue-50 text-blue-700 border-blue-300'
                        : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    <FileText className="w-4 h-4" /> Article
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditForm((f) => ({ ...f, media_type: 'video' }))}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold border transition-colors ${
                      editForm.media_type === 'video'
                        ? 'bg-blue-50 text-blue-700 border-blue-300'
                        : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    <Video className="w-4 h-4" /> Video
                  </button>
                </div>
              </div>

              {editForm.media_type === 'video' && (
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">Video URL</label>
                  <input
                    type="url"
                    value={editForm.external_url}
                    onChange={(e) => handleVideoUrlChange(e.target.value)}
                    placeholder="Paste a YouTube, Vimeo, or TikTok link"
                    className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                  {editForm.external_url && !isEmbeddableVideoUrl(editForm.external_url) && (
                    <p className="mt-1.5 text-xs text-amber-600">
                      This link doesn't look like a YouTube, Vimeo, or TikTok video — it will show readers a
                      "Watch Video" button linking out, instead of playing inline.
                    </p>
                  )}
                  {editForm.external_url && getVideoEmbedUrl(editForm.external_url) && (
                    <div className="relative w-full mt-3 rounded-lg overflow-hidden bg-black" style={{ paddingTop: '56.25%' }}>
                      <iframe
                        src={getVideoEmbedUrl(editForm.external_url) || ''}
                        title="Video preview"
                        className="absolute inset-0 w-full h-full"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                        allowFullScreen
                      />
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1.5">Title</label>
                <input
                  type="text"
                  value={editForm.title}
                  onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                  className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1.5">Description</label>
                <textarea
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                  rows={3}
                  className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-y"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1.5">Content</label>
                <div className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={suggestAngles}
                      disabled={anglesLoading}
                      className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-amber-900 bg-white border border-amber-300 rounded-lg hover:bg-amber-100 disabled:opacity-50 transition-colors flex-shrink-0"
                    >
                      <Sparkles className="w-4 h-4" />
                      {anglesLoading ? 'Thinking of angles…' : angles ? 'Suggest different angles' : 'Suggest angles'}
                    </button>
                    <input
                      type="text"
                      value={angleNote}
                      onChange={(e) => setAngleNote(e.target.value)}
                      placeholder="Optional: your own point, e.g. 'this raises school fees for families back home'"
                      className="flex-1 min-w-[220px] px-3 py-2 text-sm border border-amber-200 rounded-lg focus:ring-2 focus:ring-amber-400 focus:border-transparent"
                    />
                  </div>
                  <p className="text-xs text-amber-800 mt-1.5">
                    Proposes three perspectives on what this story means for CelebUD readers. Insert one, read it over, then Save to publish.
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={linkRelatedArticles}
                      disabled={linking || !(editForm.content || '').trim()}
                      className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-blue-900 bg-white border border-blue-300 rounded-lg hover:bg-blue-50 disabled:opacity-50 transition-colors"
                    >
                      {linking ? 'Finding related articles…' : 'Link related CelebUD articles'}
                    </button>
                    <span className="text-xs text-gray-500">Done automatically on the first save of an original; use this to redo it after edits.</span>
                  </div>
                  {linksNote && <p className="mt-2 text-sm text-blue-800">{linksNote}</p>}
                  {anglesError && <p className="mt-2 text-sm text-red-600">{anglesError}</p>}
                  {insertedAngle && (
                    <p className="mt-2 text-sm text-green-700">
                      Inserted “{insertedAngle}” into the article below — check it reads right, then Save.
                    </p>
                  )}
                  {angles && (
                    <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                      {angles.map((a) => (
                        <div key={a.heading} className="flex flex-col bg-white border border-amber-200 rounded-lg p-3">
                          <p className="text-xs font-bold uppercase tracking-wide text-amber-700">{a.label}</p>
                          <p className="text-sm font-semibold text-gray-900 mt-1">{a.heading}</p>
                          <div
                            className="text-xs text-gray-600 mt-1.5 line-clamp-6 [&_p]:mb-1"
                            dangerouslySetInnerHTML={{ __html: sanitizeHtml(a.html) }}
                          />
                          {(editForm.content || '').includes(`>${a.heading.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</h2>`) ? (
                            <span className="mt-auto pt-2 self-start text-sm font-semibold text-green-700">✓ Inserted</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => insertAngle(a)}
                              className="mt-auto pt-2 self-start text-sm font-semibold text-amber-900 underline hover:no-underline"
                            >
                              Insert this angle
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <RichTextEditor
                  value={editForm.content}
                  onChange={(html) => setEditForm((f) => ({ ...f, content: html }))}
                  placeholder="Write or paste your article here..."
                />
                {publishBlockedBy && publishBlockedBy.length > 0 && (
                  <div className="mt-2 p-4 bg-red-50 border border-red-200 rounded-lg">
                    <p className="text-sm font-semibold text-red-800 mb-2 flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                      Saved, but not published — {publishBlockedBy.length} issue{publishBlockedBy.length === 1 ? '' : 's'} must be fixed first:
                    </p>
                    <ul className="space-y-1.5">
                      {publishBlockedBy.map((v) => (
                        <li key={v.code} className="text-sm text-red-700 pl-4 -indent-4">• {v.message}</li>
                      ))}
                    </ul>
                    <p className="text-xs text-red-500 mt-2">
                      Your work is saved as a hidden draft — nothing is lost. Fix these and save again to publish.
                    </p>
                  </div>
                )}
                {suggestedImageCount > 0 && (
                  <div className="mt-2 flex items-center gap-3 p-3 bg-purple-50 border border-purple-200 rounded-lg">
                    <button
                      type="button"
                      onClick={fillSuggestedImages}
                      disabled={illustrating}
                      className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-purple-700 bg-white border border-purple-300 rounded-lg hover:bg-purple-100 disabled:opacity-50 transition-colors flex-shrink-0"
                    >
                      <ImageIcon className="w-4 h-4" />
                      {illustrating
                        ? `Generating ${illustrateProgress?.done ?? 0}/${illustrateProgress?.total ?? suggestedImageCount}…`
                        : `Fill ${suggestedImageCount} suggested image${suggestedImageCount === 1 ? '' : 's'} with AI`}
                    </button>
                    <p className="text-xs text-purple-700">
                      The draft left {suggestedImageCount === 1 ? 'a spot' : 'spots'} for a photo — generate {suggestedImageCount === 1 ? 'it' : 'them'} now, or replace with a real photo yourself in the editor.
                    </p>
                  </div>
                )}
                {illustrateError && <p className="mt-1.5 text-sm text-red-600">{illustrateError}</p>}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">Thumbnail</label>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 cursor-pointer transition-colors flex-shrink-0">
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) uploadThumbnail(file);
                          e.target.value = '';
                        }}
                        disabled={thumbnailUploading}
                      />
                      {thumbnailUploading ? 'Uploading...' : 'Upload from device'}
                    </label>
                    <button
                      type="button"
                      onClick={generateThumbnail}
                      disabled={thumbnailGenerating}
                      title="Create a conceptual thumbnail from the title & description (no real people)"
                      className="flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-purple-700 bg-purple-50 border border-purple-200 rounded-lg hover:bg-purple-100 disabled:opacity-50 transition-colors flex-shrink-0"
                    >
                      <Sparkles className="w-4 h-4" />
                      {thumbnailGenerating ? 'Generating…' : 'Generate with AI'}
                    </button>
                    <button
                      type="button"
                      onClick={matchThumbnail}
                      disabled={thumbnailMatching || !editForm.title.trim()}
                      title="Find a real, topically-matched photo based on the title & description"
                      className="flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50 transition-colors flex-shrink-0"
                    >
                      <ImageIcon className="w-4 h-4" />
                      {thumbnailMatching ? 'Matching…' : 'Match a photo'}
                    </button>
                    <input
                      type="text"
                      value={editForm.thumbnail_url}
                      onChange={(e) => setEditForm({ ...editForm, thumbnail_url: e.target.value })}
                      className="flex-1 min-w-[10rem] px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                      placeholder="or paste an image URL"
                    />
                  </div>
                  {thumbnailUploadError && <p className="mt-1.5 text-sm text-red-600">{thumbnailUploadError}</p>}
                  {editForm.thumbnail_url && (
                    <img
                      src={editForm.thumbnail_url}
                      alt="Preview"
                      className="mt-2 h-20 w-32 object-cover rounded-lg border"
                      onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
                    />
                  )}
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">Category</label>
                  <select
                    value={editForm.category_id}
                    onChange={(e) => handleCategoryChange(e.target.value)}
                    className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  >
                    <option value="">Uncategorized</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>{cat.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1.5">Author / Writer</label>
                <select
                  value={editForm.author_id}
                  onChange={(e) => handleAuthorChange(e.target.value)}
                  className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                >
                  <option value="">— Unassigned —</option>
                  {authors.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </div>

              {editForm.author_id && (
                <div className="p-4 bg-gray-50 border border-gray-200 rounded-xl space-y-3">
                  <p className="text-sm font-semibold text-gray-700">About the Author for this article</p>
                  <p className="text-xs text-gray-500">
                    Pick one of this author's saved profiles, or generate one tailored to this specific article. This is what shows on this article only — it won't change what shows on their other articles.
                  </p>

                  {bioProfiles.filter((p) => p.author_id === editForm.author_id).length > 0 && (
                    <select
                      value={selectedBioProfileId}
                      onChange={(e) => selectBioProfile(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                    >
                      <option value="">— Custom for this article —</option>
                      {bioProfiles
                        .filter((p) => p.author_id === editForm.author_id)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}{p.is_default ? ' (default)' : ''}
                          </option>
                        ))}
                    </select>
                  )}

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">About the Author</label>
                    <textarea
                      value={articleBioForm.bio}
                      onChange={(e) => { setArticleBioForm({ ...articleBioForm, bio: e.target.value }); setSelectedBioProfileId(''); }}
                      rows={3}
                      placeholder="e.g. Matthew Ayandare is a licensed financial advisor..."
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm resize-y"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">Disclaimer (optional)</label>
                    <textarea
                      value={articleBioForm.disclaimer}
                      onChange={(e) => { setArticleBioForm({ ...articleBioForm, disclaimer: e.target.value }); setSelectedBioProfileId(''); }}
                      rows={2}
                      placeholder="e.g. This article is for educational purposes only and is not financial advice..."
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm resize-y"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={generateArticleBio}
                      disabled={bioGenerating}
                      className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-violet-600 rounded-lg hover:bg-violet-700 disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {bioGenerating ? 'Generating...' : 'Generate new bio for this article'}
                    </button>
                  </div>
                  {bioGenError && <p className="text-xs text-red-600">{bioGenError}</p>}

                  {bioAiGenerated && (
                    <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                      <p><span className="font-semibold">AI-generated bio — review before saving.</span> Edit above if needed.</p>
                    </div>
                  )}

                  <div className="pt-2 border-t border-gray-200">
                    <label className="flex items-center gap-2 text-xs font-semibold text-gray-700">
                      <input
                        type="checkbox"
                        checked={saveProfileEnabled}
                        onChange={(e) => setSaveProfileEnabled(e.target.checked)}
                      />
                      Save this as a reusable profile for future articles
                    </label>
                    {saveProfileEnabled && (
                      <div className="mt-2 space-y-2">
                        <input
                          type="text"
                          value={saveProfileLabel}
                          onChange={(e) => setSaveProfileLabel(e.target.value)}
                          placeholder="Profile name, e.g. 'Fin-Advisor'"
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        />
                        <div className="flex flex-wrap gap-x-4 gap-y-1">
                          {categories.map((cat) => (
                            <label key={cat.id} className="flex items-center gap-1.5 text-xs text-gray-600">
                              <input
                                type="checkbox"
                                checked={saveProfileCategorySlugs.includes(cat.slug)}
                                onChange={() => toggleSaveProfileCategory(cat.slug)}
                              />
                              {cat.name}
                            </label>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={saveBioProfileNow}
                          disabled={savingBioProfile || !saveProfileLabel.trim()}
                          className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                        >
                          {savingBioProfile ? 'Saving...' : 'Save profile'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">SEO Title</label>
                  <input
                    type="text"
                    value={editForm.seo_title}
                    onChange={(e) => setEditForm({ ...editForm, seo_title: e.target.value })}
                    className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    placeholder="Custom SEO title"
                  />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">SEO Keywords</label>
                  <input
                    type="text"
                    value={editForm.seo_keywords}
                    onChange={(e) => setEditForm({ ...editForm, seo_keywords: e.target.value })}
                    className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    placeholder="keyword1, keyword2, ..."
                  />
                </div>
              </div>

              <div className="flex items-center gap-6">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editForm.is_featured}
                    onChange={(e) => setEditForm({ ...editForm, is_featured: e.target.checked })}
                    className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500"
                  />
                  <span className="text-sm font-medium text-gray-700">Featured</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer" title="Pinned articles stay on the site until you unpin or archive them. The nightly trending job cannot remove them.">
                  <input
                    type="checkbox"
                    checked={editForm.is_pinned}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        is_pinned: e.target.checked,
                        // Pinning implies featured; unpinning leaves the
                        // featured state alone so it can expire normally.
                        is_featured: e.target.checked ? true : editForm.is_featured,
                      })
                    }
                    className="w-4 h-4 text-amber-600 rounded border-gray-300 focus:ring-amber-500"
                  />
                  <span className="text-sm font-medium text-gray-700">
                    Pin permanently
                    <span className="block text-xs font-normal text-gray-500">Stays until you remove it</span>
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editForm.is_trending}
                    onChange={(e) => setEditForm({ ...editForm, is_trending: e.target.checked })}
                    className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500"
                  />
                  <span className="text-sm font-medium text-gray-700">Trending</span>
                </label>
              </div>
            </div>

            <div className="sticky bottom-0 bg-gray-50 border-t border-gray-200 px-6 py-4 flex flex-wrap items-center justify-end gap-3 rounded-b-2xl">
              {/* Scheduling only applies to something not yet live: a new
                  article, a draft, or one already scheduled. Re-scheduling a
                  live article would take it down, so it isn't offered. */}
              {(!editingArticle || editingArticle.is_published === false) && (
                <div className="mr-auto flex flex-wrap items-center gap-2 text-sm">
                  <Clock className="w-4 h-4 text-blue-600" />
                  <label htmlFor="schedule-at" className="font-medium text-gray-700">Publish</label>
                  <input
                    id="schedule-at"
                    type="datetime-local"
                    value={editForm.schedule_at}
                    min={toLocalInput(new Date(Date.now() + 5 * 60_000).toISOString())}
                    onChange={(e) => setEditForm({ ...editForm, schedule_at: e.target.value })}
                    className="px-2 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    title="Leave empty to publish as soon as you save"
                  />
                  {editForm.schedule_at ? (
                    <>
                      <span className="text-xs text-gray-500">
                        {(() => {
                          const d = new Date(editForm.schedule_at);
                          return Number.isNaN(d.getTime()) ? '' : `= ${fmtWhen(d.toISOString(), 'Africa/Lagos')} in Lagos`;
                        })()}
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditForm({ ...editForm, schedule_at: '' })}
                        className="text-xs font-semibold text-gray-500 hover:text-red-600 underline"
                      >
                        Clear (publish now)
                      </button>
                    </>
                  ) : (
                    <span className="text-xs text-gray-500">empty = publish now</span>
                  )}
                </div>
              )}
              <button
                onClick={closeEditor}
                className="px-5 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={saveArticle}
                disabled={saving || !editForm.title.trim()}
                className="flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <Save className="w-4 h-4" />
                {saving
                  ? 'Saving...'
                  : editForm.schedule_at && (!editingArticle || editingArticle.is_published === false)
                    ? 'Schedule'
                    : editingArticle ? 'Save Changes' : 'Create Article'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Share Modal */}
      {shareArticle && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="border-b border-gray-200 px-6 py-4 flex items-center justify-between sticky top-0 bg-white rounded-t-2xl z-10">
              <h2 className="text-lg font-bold text-gray-900">Share Article</h2>
              <button
                onClick={() => { setShareArticle(null); setShareResult(null); }}
                className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-5">
              <p className="text-sm font-semibold text-gray-800 line-clamp-2 leading-snug">{shareArticle.title}</p>

              {/* Auto-post section — most important, shown first */}
              <div className="bg-gradient-to-br from-blue-50 to-indigo-50 border border-blue-200 rounded-xl p-4 space-y-3">
                <p className="text-xs font-bold text-blue-700 uppercase tracking-wider">Auto-Post to Channels</p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => pushSingleArticle(shareArticle)}
                    disabled={sharePosting}
                    className="flex items-center justify-center gap-2 px-3 py-2.5 bg-blue-600 text-white rounded-lg font-semibold text-sm hover:bg-blue-700 disabled:opacity-50 transition-colors"
                  >
                    {sharePosting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Facebook className="w-4 h-4" />}
                    Facebook Page
                  </button>
                  <button
                    onClick={() => pushSingleArticle(shareArticle)}
                    disabled={sharePosting}
                    className="flex items-center justify-center gap-2 px-3 py-2.5 bg-sky-500 text-white rounded-lg font-semibold text-sm hover:bg-sky-600 disabled:opacity-50 transition-colors"
                  >
                    {sharePosting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    Telegram Channel
                  </button>
                </div>
                {shareResult && (
                  <p className={`text-xs font-medium leading-relaxed px-1 ${shareResult.startsWith('Error') ? 'text-red-600' : 'text-blue-800'}`}>
                    {shareResult}
                  </p>
                )}
              </div>

              {/* WhatsApp Channel — manual copy */}
              <div className="bg-green-50 border border-green-200 rounded-xl p-4">
                <div className="flex items-start justify-between gap-3 mb-2">
                  <div>
                    <p className="text-xs font-bold text-green-700 uppercase tracking-wider">WhatsApp Channel</p>
                    <p className="text-xs text-green-600 mt-0.5">Copy text, then paste in your WhatsApp Channel app</p>
                  </div>
                  <button
                    onClick={() => copyForWhatsApp(shareArticle)}
                    className={`flex items-center gap-1.5 px-3 py-2 rounded-lg font-semibold text-sm transition-all shrink-0 ${
                      copiedId === shareArticle.id
                        ? 'bg-green-600 text-white'
                        : 'bg-green-500 text-white hover:bg-green-600'
                    }`}
                  >
                    {copiedId === shareArticle.id
                      ? <><CheckCheck className="w-4 h-4" /> Copied!</>
                      : <><Copy className="w-4 h-4" /> Copy Post</>
                    }
                  </button>
                </div>
                <div className="bg-white/70 rounded-lg p-2.5 text-xs text-gray-600 font-mono leading-relaxed border border-green-100">
                  <p className="font-bold text-gray-800">{shareArticle.title}</p>
                  {shareArticle.description && (
                    <p className="mt-1 text-gray-600">{shareArticle.description.slice(0, 120)}{shareArticle.description.length > 120 ? '...' : ''}</p>
                  )}
                  <p className="mt-1.5 text-blue-600">celebud.com/article/{shareArticle.id}</p>
                  <p className="text-gray-400 mt-0.5">#CelebUD #News</p>
                </div>
                <p className="text-[11px] text-green-600 mt-2 flex items-center gap-1">
                  <MessageCircle className="w-3 h-3" />
                  After copying: open WhatsApp → your Channel → New Update → paste
                </p>
              </div>

              {/* Share links */}
              <div>
                <p className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3">Share Links (open in browser)</p>
                <div className="grid grid-cols-2 gap-2">
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(shareArticle.title + '\n\nRead on CelebUD: https://www.celebud.com/article/' + shareArticle.id)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 px-3 py-2.5 bg-green-500 text-white rounded-lg font-semibold text-sm hover:bg-green-600 transition-colors"
                  >
                    <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 24 24"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                    WA Share
                  </a>
                  <a
                    href={`https://t.me/share/url?url=${encodeURIComponent('https://www.celebud.com/article/' + shareArticle.id)}&text=${encodeURIComponent(shareArticle.title)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 px-3 py-2.5 bg-sky-500 text-white rounded-lg font-semibold text-sm hover:bg-sky-600 transition-colors"
                  >
                    <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 24 24"><path d="M11.944 0A12 12 0 000 12a12 12 0 0012 12 12 12 0 0012-12A12 12 0 0012 12 12 12 0 0011.944 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 01.171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>
                    TG Share
                  </a>
                  <a
                    href={`https://twitter.com/intent/tweet?url=${encodeURIComponent('https://www.celebud.com/article/' + shareArticle.id)}&text=${encodeURIComponent(shareArticle.title)}&via=celebudmedia`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 px-3 py-2.5 bg-black text-white rounded-lg font-semibold text-sm hover:bg-gray-800 transition-colors"
                  >
                    <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 24 24"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.746l7.73-8.835L1.254 2.25H8.08l4.253 5.622L18.244 2.25zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77z"/></svg>
                    X / Twitter
                  </a>
                  <a
                    href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent('https://www.celebud.com/article/' + shareArticle.id)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 px-3 py-2.5 bg-blue-600 text-white rounded-lg font-semibold text-sm hover:bg-blue-700 transition-colors"
                  >
                    <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 24 24"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>
                    FB Share
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
