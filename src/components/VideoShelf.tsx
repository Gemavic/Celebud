// The homepage "Video" tab. Videos are uploaded through the Creator Studio
// and stored in creator_content — not in media_content, which the article
// lists read — so this component lists them itself (plus any article-style
// videos), newest first, each opening on its /watch page.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Play } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatDistanceToNow } from '../utils/date';

interface VideoItem {
  id: string;
  title: string;
  description: string | null;
  thumbnail_url: string | null;
  media_url: string | null;
  external_url: string | null;
  published_at: string | null;
  created_at: string;
  href: string;
}

const isFile = (u: string | null) => !!u && /\.(mp4|webm|mov|m4v)(\?|$)/i.test(u);

export function VideoShelf() {
  const [items, setItems] = useState<VideoItem[] | null>(null);

  useEffect(() => {
    (async () => {
      const [creator, articles] = await Promise.allSettled([
        supabase
          .from('creator_content')
          .select('id, title, description, thumbnail_url, media_url, external_url, published_at, created_at')
          .in('content_type', ['video', 'clip'])
          .in('status', ['published', 'live'])
          .order('published_at', { ascending: false, nullsFirst: false })
          .limit(60),
        supabase
          .from('media_content')
          .select('id, title, description, thumbnail_url, media_url, external_url, published_at, created_at')
          .eq('media_type', 'video')
          .eq('is_published', true)
          .order('published_at', { ascending: false })
          .limit(30),
      ]);
      const list: VideoItem[] = [];
      if (creator.status === 'fulfilled') {
        for (const v of (creator.value.data || []) as Omit<VideoItem, 'href'>[]) {
          if (v.media_url || v.external_url) list.push({ ...v, href: `/watch/${v.id}` });
        }
      }
      if (articles.status === 'fulfilled') {
        for (const v of (articles.value.data || []) as Omit<VideoItem, 'href'>[]) list.push({ ...v, href: `/article/${v.id}` });
      }
      list.sort((a, b) => Date.parse(b.published_at || b.created_at) - Date.parse(a.published_at || a.created_at));
      setItems(list);
    })();
  }, []);

  if (!items) {
    return <div className="flex justify-center py-16"><Loader2 className="w-8 h-8 animate-spin text-red-600" /></div>;
  }
  if (items.length === 0) {
    return <p className="text-center py-16 text-gray-500 text-lg">No videos yet.</p>;
  }
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-8">
      {items.map((v) => (
        <Link key={v.href} to={v.href} className="group block">
          <div className="relative aspect-video rounded-xl overflow-hidden bg-gray-900">
            {v.thumbnail_url ? (
              <img src={v.thumbnail_url} alt={v.title} loading="lazy" className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />
            ) : isFile(v.media_url) ? (
              // No thumbnail saved: show the video's own first frame.
              <video src={`${v.media_url}#t=0.5`} preload="metadata" muted playsInline className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-gray-800 to-gray-900" />
            )}
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="w-14 h-14 rounded-full bg-red-600/90 group-hover:bg-red-600 flex items-center justify-center shadow-lg">
                <Play className="w-6 h-6 text-white ml-0.5" fill="currentColor" />
              </span>
            </span>
          </div>
          <h3 className="mt-3 font-semibold text-gray-900 group-hover:text-red-600 line-clamp-2">{v.title}</h3>
          {v.description && <p className="text-sm text-gray-500 line-clamp-2 mt-1">{v.description}</p>}
          <p className="text-xs text-gray-400 mt-1">{formatDistanceToNow(v.published_at || v.created_at)}</p>
        </Link>
      ))}
    </div>
  );
}
