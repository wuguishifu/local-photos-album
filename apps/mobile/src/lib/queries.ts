import { QueryClient, useInfiniteQuery, useQuery } from '@tanstack/react-query';

import { type Album, get, HttpError, type Page, TailnetError } from './api';
import type { Library } from './libraries';

const PAGE = 200;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      // Asking again only helps if the server couldn't be reached or is having trouble.
      retry: (failures, error) =>
        failures < 1 &&
        error instanceof HttpError &&
        !(error instanceof TailnetError) &&
        (error.status === 0 || error.status >= 500),
    },
  },
});

/** Asks again for what couldn't reach its server, as the tailnet connects. */
export const refetchUnreachable = () =>
  queryClient.refetchQueries({
    predicate: ({ state }) =>
      state.error instanceof HttpError && state.error.status === 0,
  });

/** An album, or the library itself if `id` is null. */
export const useAlbum = (library: Library, id: number | null) =>
  useQuery({
    queryKey: [library.id, 'album', id],
    queryFn: () => get<Album>(library, id === null ? 'albums' : `albums/${id}`),
  });

/** What's directly in an album, oldest first, loaded a page at a time. */
export const useItems = (
  library: Library,
  album: number,
  options: { enabled?: boolean; refetchOnMount?: boolean } = {},
) =>
  useInfiniteQuery({
    queryKey: [library.id, 'items', album],
    queryFn: ({ pageParam }) =>
      get<Page>(
        library,
        `albums/${album}/items?limit=${PAGE}${pageParam && `&after=${pageParam}`}`,
      ),
    initialPageParam: '',
    getNextPageParam: (page) => page.next,
    ...options,
  });
