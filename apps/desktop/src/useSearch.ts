import { useCallback, useEffect, useMemo, useState } from 'react';

import { api, errorText } from './api';
import { emptyFilters, type Filters, type Hit, type SearchResponse } from './types';

const defaults = emptyFilters();
const noHits: Hit[] = [];

interface Options {
  limit: number;
  filters?: Filters;
  semantic?: boolean;
  revision?: string;
  spotlight?: boolean;
}

interface Result {
  response?: SearchResponse;
  error?: string;
  loading: boolean;
}

// Each request owns its results, including during the render before effect cleanup.
// A second pass can reorder the same files, so navigate by file ID, never by rank.
export function useSearch({ limit, filters = defaults, semantic = true, revision, spotlight = false }: Options) {
  const [query, setQuery] = useState('');
  const [composing, setComposing] = useState(false);
  const [media, setMedia] = useState<string | null>(null);
  const [attempt, retry] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const text = media ? '' : query.trim();
  const request = useMemo(
    () => ({ query: text, limit, filters, semantic, media, composing }),
    [text, limit, filters, semantic, media, composing],
  );
  const [result, setResult] = useState<Result & { request: typeof request }>();
  const [selection, select] = useState<{ request: typeof request; id: number }>();
  const selectHit = useCallback((hit: Hit) => select({ request, id: hit.fileId }), [request]);
  const current = result?.request === request ? result : undefined;
  const hits = current?.response?.hits ?? noHits;
  const selected = selection?.request === request ? hits.find((h) => h.fileId === selection.id) : undefined;

  useEffect(() => {
    if (request.composing) return;
    let disposed = false;
    let fused = false;
    let hybridFailure: string | undefined;
    let timer: number | undefined;
    const { media, query, filters, semantic, limit } = request;
    const req = { query, filters, limit, semantic: false };
    const search = async (hybrid: boolean) => {
      try {
        let response: SearchResponse;
        if (media) {
          response = await api.searchMedia(media, limit, filters.kinds, filters);
        } else if (spotlight && !query) {
          const recent = await api.recent(limit);
          response = {
            hits: recent,
            total: recent.length,
            keywordMs: 0,
            semanticMs: 0,
            semanticActive: false,
            note: null,
          };
        } else {
          response = hybrid ? await api.search({ ...req, semantic: true }) : await api.searchKeyword(req);
        }
        if (disposed || fused) return;
        fused = hybrid;
        setResult({
          request,
          response,
          error: hybridFailure,
          loading: !hybrid && !hybridFailure && timer != null && !response.hits.length,
        });
      } catch (e) {
        if (disposed || fused) return;
        if (hybrid) hybridFailure = errorText(e);
        // An unavailable second pass should not take usable keyword hits away.
        setResult((prev) => ({
          request,
          error: errorText(e),
          loading: false,
          response: hybrid && prev?.request === request ? prev.response : undefined,
        }));
      }
    };
    if (query && semantic) timer = window.setTimeout(() => void search(true), 350);
    void search(false);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [request, spotlight, revision, attempt]);

  function changeText(value: string) {
    setNotice(null);
    setMedia(null);
    setQuery(value);
  }

  function changeMedia(path: string | null) {
    setNotice(null);
    if (path && spotlight) setQuery('');
    if (media === path) retry((n) => n + 1);
    setMedia(path);
  }

  return {
    query,
    changeText,
    media,
    changeMedia,
    hits,
    selected,
    setComposing,
    selectHit,
    loading: !current || current.loading,
    response: current?.response,
    error: notice || current?.error,
    setNotice,
    retry: () => {
      setNotice(null);
      retry((n) => n + 1);
    },
  };
}
