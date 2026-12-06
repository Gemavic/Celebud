import { Clock, TrendingUp } from 'lucide-react';
import { Link } from 'react-router-dom';
import { MediaContentWithRelations } from '../lib/database.types';
import { formatDistanceToNow } from '../utils/date';
import { buildArticleUrl } from '../utils/articleUrl';

interface HeroProps {
  featuredContent: MediaContentWithRelations[];
  /** Label on the main story, e.g. "CelebUD Original" when the hero shows the newsroom's own work. */
  badge?: string;
}

export function Hero({ featuredContent, badge = 'Featured' }: HeroProps) {
  if (!featuredContent || featuredContent.length === 0) {
    return null;
  }

  const mainFeatured = featuredContent[0];
  const sideFeatured = featuredContent.length > 1 ? featuredContent.slice(1, 3) : [];
  const fallbackImage = 'https://images.unsplash.com/photo-1504711434969-e33886168f5c?w=1200&q=80';

  return (
    <section className="pb-12 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Thumbnails are made 16:9, often with words in them. On phones and
            tablets the picture keeps that shape (nothing cropped, nothing
            covered) and the headline sits on a dark strip below it; from lg
            up there is room for the full-height card with the overlay. */}
        <Link to={buildArticleUrl(mainFeatured)} className="lg:col-span-2 relative group cursor-pointer overflow-hidden rounded-3xl shadow-2xl flex flex-col bg-gray-900">
          <div className="relative aspect-video lg:aspect-auto lg:h-[500px] overflow-hidden">
            <div className="hidden lg:block absolute inset-0 bg-gradient-to-t from-black via-black/50 to-transparent z-10" />
            <img
              src={mainFeatured.thumbnail_url || fallbackImage}
              alt={mainFeatured.title}
              loading="eager"
              fetchPriority="high"
              width={1280}
              height={720}
              decoding="async"
              onError={(e) => {
                const target = e.target as HTMLImageElement;
                target.src = fallbackImage;
              }}
              className="absolute inset-0 w-full h-full object-cover transform group-hover:scale-105 transition-transform duration-700"
            />
            <div className="absolute top-3 left-3 sm:top-5 sm:left-5 z-20 flex flex-wrap items-center gap-2">
              <span className="bg-red-600 text-white px-2.5 py-1 rounded text-[11px] font-semibold uppercase tracking-wide flex items-center gap-1 shadow">
                <TrendingUp className="w-3 h-3" />
                <span>{badge}</span>
              </span>
              {mainFeatured.categories && (
                <span className="px-2.5 py-1 rounded text-[11px] font-semibold uppercase tracking-wide bg-white/95 text-gray-900 shadow">
                  {mainFeatured.categories.name}
                </span>
              )}
            </div>
          </div>

          <div className="p-5 sm:p-6 lg:p-8 lg:absolute lg:bottom-0 lg:left-0 lg:right-0 z-20">
            <h2 className="text-xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-white mb-3 leading-[1.2] line-clamp-3">
              {mainFeatured.title}
            </h2>

            <div className="flex items-center space-x-3 text-gray-300 text-xs">
              <Clock className="w-3.5 h-3.5" />
              <span>{formatDistanceToNow(mainFeatured.published_at)}</span>
            </div>
          </div>
        </Link>

        <div className="space-y-6">
          {sideFeatured.length > 0 && sideFeatured.map((content) => (
            <Link
              key={content.id}
              to={buildArticleUrl(content)}
              className="relative group cursor-pointer overflow-hidden rounded-2xl shadow-xl flex flex-col bg-gray-900 lg:block lg:h-[242px]"
            >
              <div className="relative aspect-video lg:aspect-auto lg:absolute lg:inset-0 overflow-hidden">
                <div className="hidden lg:block absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent z-10" />
                <img
                  src={content.thumbnail_url || fallbackImage}
                  alt={content.title}
                  loading="lazy"
                  width={1280}
                  height={720}
                  onError={(e) => {
                    const target = e.target as HTMLImageElement;
                    target.src = fallbackImage;
                  }}
                  className="absolute inset-0 w-full h-full object-cover transform group-hover:scale-105 transition-transform duration-700"
                />
                {content.categories && (
                  <span className="absolute top-3 left-3 lg:top-4 lg:left-4 z-20 px-2.5 py-1 rounded text-[11px] font-semibold uppercase tracking-wide bg-white/95 text-gray-900 shadow">
                    {content.categories.name}
                  </span>
                )}
              </div>

              <div className="p-4 lg:absolute lg:bottom-0 lg:left-0 lg:right-0 z-20">
                <h3 className="text-lg font-bold tracking-tight text-white line-clamp-2 leading-snug">
                  {content.title}
                </h3>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
