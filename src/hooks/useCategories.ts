import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';

export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('categories')
        .select('*')
        .gt('display_order', 0)
        .order('display_order');

      if (error) throw error;
      return data || [];
    },
    staleTime: 60 * 60 * 1000,
  });
}

export function useSearchArticles(searchQuery: string) {
  return useQuery({
    queryKey: ['articles', 'search', searchQuery],
    queryFn: async () => {
      if (!searchQuery.trim()) return [];

      const { data, error } = await supabase
        .from('media_content')
        .select('*, categories(*), authors(*)')
        .eq('is_published', true)
        .eq('is_tribute', false) // personal tributes: own pages only, not in lists (AdSense review, Dec 2026)
        .or(
          `title.ilike.%${searchQuery}%,description.ilike.%${searchQuery}%,content.ilike.%${searchQuery}%`
        )
        .order('published_at', { ascending: false })
        .limit(20);

      if (error) throw error;
      return data || [];
    },
    enabled: searchQuery.trim().length > 0,
    staleTime: 30 * 60 * 1000,
  });
}
