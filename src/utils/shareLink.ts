// Adds a source tag to links people share from CelebUD, so a visit that
// arrives from WhatsApp, Telegram or a phone's share sheet is counted under
// that app instead of "Direct" (messaging apps send no referrer).
// The tag is read once by ArticleDetail when the visit is recorded, then
// removed from the address bar. Google ignores it: every article page
// carries a canonical URL without it.
export type ShareSource =
  | 'whatsapp' | 'facebook' | 'x' | 'threads' | 'telegram' | 'linkedin'
  | 'instagram' | 'email' | 'copy' | 'native' | 'newsletter';

export function shareLink(url: string, source: ShareSource): string {
  try {
    const u = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'https://celebud.com');
    ['utm_source', 'utm_medium', 'utm_campaign'].forEach((k) => u.searchParams.delete(k));
    u.searchParams.set('utm_source', source);
    u.searchParams.set('utm_medium', 'share');
    return u.toString();
  } catch {
    return url;
  }
}

/** The share source on the current page's URL, if any (letters only). */
export function readShareSource(): string | null {
  if (typeof window === 'undefined') return null;
  const s = new URLSearchParams(window.location.search).get('utm_source');
  return s && /^[a-z0-9_-]{1,30}$/i.test(s) ? s.toLowerCase() : null;
}

/** Removes utm_* tags from the address bar without reloading. */
export function stripShareTags(): void {
  if (typeof window === 'undefined') return;
  const u = new URL(window.location.href);
  let changed = false;
  [...u.searchParams.keys()].forEach((k) => { if (k.startsWith('utm_')) { u.searchParams.delete(k); changed = true; } });
  if (changed) window.history.replaceState(window.history.state, '', u.pathname + (u.search || '') + u.hash);
}
