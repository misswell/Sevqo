import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from 'react';

import { api, errorText } from '../api';
import type { Hit, Kind, Moment, Root } from '../types';
import { dateThresholdNs, fileName, firstMediaPath, mediaKindOf, sizeRange } from '../format';
import { kindOrder, labels } from '../i18n';
import { useFileDrop } from '../hooks';
import { useSearch } from '../useSearch';
import { ModelPrompt } from './ModelPrompt';
import { hasMeta, isMac } from '../scope';
import { CloseIcon, FilterIcon, ImageIcon, SearchIcon, SidebarIcon } from './Icons';
import { Btn, Chip, EmptyState, Note, Select } from './ui';
import { ResultRow, type RowHandlers } from './ResultRow';

export interface SearchAreaProps {
  roots: Root[];
  semanticReady: boolean;
  sidebarOpen: boolean;
  blocked: boolean;
  indexRevision: string;
  toggleSidebar: () => void;
  onAddFolder: () => void;
  onSelect: (hit: Hit | null) => void;
  onMoment: (hit: Hit, moment: Moment) => void;
  inputRef: RefObject<HTMLInputElement>;
}

export function SearchArea({
  roots,
  semanticReady,
  sidebarOpen,
  blocked,
  indexRevision,
  toggleSidebar,
  onAddFolder,
  onSelect,
  onMoment,
  inputRef,
}: SearchAreaProps): ReactElement {
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [rootId, setRootId] = useState<number | null>(null);
  const [sizeIdx, setSizeIdx] = useState(0);
  const [dateIdx, setDateIdx] = useState(0);
  const [limit, setLimit] = useState(40);
  const [semantic, setSemantic] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [path, setPath] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const enabled = roots.filter((r) => r.enabled);
  const scope = enabled.some((r) => r.id === rootId) ? rootId : null;
  useEffect(() => {
    if (scope !== rootId) setRootId(scope);
  }, [scope, rootId]);
  const filters = useMemo(() => {
    const [minSize, maxSize] = sizeRange(sizeIdx);
    return { kinds, rootId: scope, minSize, maxSize, afterNs: dateThresholdNs(dateIdx), beforeNs: null };
  }, [kinds, scope, sizeIdx, dateIdx]);
  const filterCount = [kinds.length, scope != null, sizeIdx, dateIdx].filter(Boolean).length;
  const revision = [indexRevision, semanticReady, ...enabled.map((r) => r.id)].join(':');
  const {
    query,
    changeText,
    media,
    changeMedia,
    hits,
    selected,
    selectHit,
    response,
    loading,
    error,
    setNotice,
    retry,
    setComposing,
  } = useSearch({ limit, filters, revision, semantic: semantic && semanticReady });
  const video = mediaKindOf(media || path)?.kind === 'video';
  const mediaTitle = video ? labels.search.videoModeTitle : labels.search.imageModeTitle;
  const activeIndex = selected ? hits.indexOf(selected) : -1;

  useLayoutEffect(() => {
    onSelect(selected ?? null);
    if (selected) {
      list.current?.querySelector<HTMLElement>('.row-selected')?.scrollIntoView({ block: 'nearest' });
    } else if (list.current) {
      list.current.scrollTop = 0;
    }
  }, [selected, onSelect, hits]);

  const dropping = useFileDrop((paths) => {
    if (blocked) return;
    const found = firstMediaPath(paths);
    if (!found) return setNotice(labels.search.mediaDropIgnored);
    setPath(found.path);
    setMediaOpen(true);
    changeMedia(found.path);
  });

  function closeMedia() {
    setMediaOpen(false);
    if (media) changeMedia(null);
    inputRef.current?.focus();
  }

  function clearFilters() {
    setKinds([]);
    setRootId(null);
    setSizeIdx(0);
    setDateIdx(0);
  }

  const open = useCallback(
    (hit: Hit, reveal: boolean) => {
      const fn = reveal ? api.revealInFolder : api.openFile;
      fn(hit.path).catch((e) => setNotice(errorText(e)));
    },
    [setNotice],
  );

  const handlers = useMemo<RowHandlers>(
    () => ({ onSelect: selectHit, onOpen: open, onMoment }),
    [selectHit, open, onMoment],
  );

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || (e.target as HTMLElement).closest('button')) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!hits.length) return;
      e.preventDefault();
      const next = activeIndex + (e.key === 'ArrowDown' ? 1 : -1);
      selectHit(hits[Math.min(hits.length - 1, Math.max(0, next))]);
    } else if (e.key === 'Enter' && hits.length) {
      e.preventDefault();
      open(selected ?? hits[0], hasMeta(e));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (mediaOpen) closeMedia();
      else if (query) changeText('');
      else if (expanded) setExpanded(false);
      else inputRef.current?.blur();
    }
  }

  function emptyState() {
    if (loading) return <EmptyState title={labels.search.loading} />;
    if (error)
      return <EmptyState title={labels.search.errorTitle} action={<Btn onClick={retry}>{labels.common.retry}</Btn>} />;
    if (!enabled.length) {
      return (
        <EmptyState
          title={roots.length ? labels.search.noScope : labels.roots.empty}
          hint={roots.length ? labels.search.enableScope : labels.roots.emptyHint}
          action={
            roots.length && sidebarOpen ? null : (
              <Btn tone="primary" onClick={roots.length ? toggleSidebar : onAddFolder}>
                {roots.length ? labels.search.showSidebar : labels.roots.add}
              </Btn>
            )
          }
        />
      );
    }
    if (!query.trim() && !media && !filterCount) {
      return (
        <EmptyState
          title={labels.search.noFiles}
          hint={labels.search.startIndex}
          action={!sidebarOpen && <Btn onClick={toggleSidebar}>{labels.search.showSidebar}</Btn>}
        />
      );
    }
    return (
      <EmptyState
        title={labels.search.emptyNoResult}
        hint={labels.search.emptyNoResultHint}
        action={filterCount ? <Btn onClick={clearFilters}>{labels.search.filterClear}</Btn> : null}
      />
    );
  }

  const sidebarLabel = sidebarOpen ? labels.search.hideSidebar : labels.search.showSidebar;
  const title = media
    ? mediaTitle + ' · ' + fileName(media)
    : query.trim()
      ? '“' + query.trim() + '”'
      : labels.search.recentFilesTitle;
  const semanticHint = !semanticReady && (media || (semantic && query.trim()));

  return (
    <section className="search">
      {dropping && !blocked ? <div className="drop-hint">{labels.search.mediaDropHint}</div> : null}
      <div className="search-top">
        <button
          className="icon-btn side-toggle"
          onClick={toggleSidebar}
          title={sidebarLabel}
          aria-label={sidebarLabel}
          aria-expanded={sidebarOpen}
          aria-controls="sidebar"
        >
          <SidebarIcon size={18} />
        </button>
        <div className="search-input-wrap">
          <span className="search-input-icon">
            <SearchIcon size={17} />
          </span>
          <input
            ref={inputRef}
            className="search-input"
            type="text"
            value={query}
            autoFocus
            aria-controls="search-results"
            aria-activedescendant={selected ? 'result-' + selected.fileId : undefined}
            placeholder={labels.search.placeholder}
            aria-label={labels.search.placeholder}
            spellCheck={false}
            autoComplete="off"
            onKeyDown={onKeyDown}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onChange={(e) => {
              setMediaOpen(false);
              changeText(e.target.value);
            }}
          />
          {query ? (
            <button
              className="search-input-clear"
              aria-label={labels.common.clear}
              title={labels.common.clear}
              onClick={() => {
                setMediaOpen(false);
                changeText('');
                inputRef.current?.focus();
              }}
            >
              <CloseIcon size={14} />
            </button>
          ) : (
            <span className="kbd">{isMac() ? '⌘K' : 'Ctrl K'}</span>
          )}
        </div>
        <button
          className="btn media-toggle"
          aria-label={labels.search.media}
          aria-expanded={mediaOpen}
          title={labels.search.imagePathPlaceholder}
          onClick={() => (mediaOpen ? closeMedia() : setMediaOpen(true))}
        >
          <ImageIcon />
          <span>{labels.search.media}</span>
        </button>
      </div>

      {mediaOpen && (
        <div className="image-search">
          <input
            className="input input-mono image-path"
            type="text"
            value={path}
            autoFocus
            placeholder={labels.search.imagePathPlaceholder}
            aria-label={labels.search.imagePathPlaceholder}
            spellCheck={false}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter' && path.trim() && !loading) changeMedia(path.trim());
              if (e.key === 'Escape') closeMedia();
            }}
          />
          <Btn tone="primary" onClick={() => changeMedia(path.trim())} disabled={!path.trim() || loading}>
            {labels.search.imageSearchButton}
          </Btn>
          <button
            className="icon-btn"
            onClick={closeMedia}
            aria-label={video ? labels.search.videoModeClear : labels.search.imageModeClear}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      <div className="search-actions">
        <div className="filter-group" role="group" aria-label={labels.search.filterKinds}>
          {kindOrder.map((k) => (
            <Chip
              key={k}
              active={kinds.includes(k)}
              title={labels.kinds[k]}
              onClick={() => setKinds((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]))}
            >
              {labels.kinds[k]}
            </Chip>
          ))}
        </div>
        {!media && (
          <Chip active={semantic} onClick={() => setSemantic((v) => !v)} title={labels.search.semanticHint}>
            {semantic ? labels.search.semanticOn : labels.search.semanticOff}
          </Chip>
        )}
        <button className="btn btn-sm filter-toggle" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          <FilterIcon size={13} />
          {labels.search.filters}
          {filterCount ? ' · ' + filterCount : ''}
        </button>
      </div>

      {expanded && (
        <div className="filters">
          <div className="filter-group">
            <span className="filter-label">{labels.search.filterRoot}</span>
            <Select
              ariaLabel={labels.search.filterRoot}
              value={scope == null ? 'all' : String(scope)}
              onChange={(v) => setRootId(v === 'all' ? null : Number(v))}
              options={[
                { value: 'all', label: labels.common.all },
                ...enabled.map((r) => ({ value: String(r.id), label: r.label || r.path })),
              ]}
            />
          </div>
          <div className="filter-group">
            <span className="filter-label">{labels.search.filterSize}</span>
            <Select
              ariaLabel={labels.search.filterSize}
              value={String(sizeIdx)}
              onChange={(v) => setSizeIdx(Number(v))}
              options={labels.search.sizeOptions.map((label, i) => ({ value: String(i), label }))}
            />
          </div>
          <div className="filter-group">
            <span className="filter-label">{labels.search.filterDate}</span>
            <Select
              ariaLabel={labels.search.filterDate}
              value={String(dateIdx)}
              onChange={(v) => setDateIdx(Number(v))}
              options={labels.search.dateOptions.map((label, i) => ({ value: String(i), label }))}
            />
          </div>
          <div className="filter-group">
            <span className="filter-label">{labels.search.resultLimit}</span>
            <Select
              ariaLabel={labels.search.resultLimit}
              value={String(limit)}
              onChange={(v) => setLimit(Number(v))}
              options={[20, 40, 100].map((n) => ({ value: String(n), label: String(n) }))}
            />
          </div>
        </div>
      )}

      {(response?.note || semanticHint || error) && (
        <div className="search-notices">
          {response?.note && <Note>{response.note}</Note>}
          {semanticHint && !media && <Note>{labels.search.semanticUnavailable}</Note>}
          {semanticHint && <ModelPrompt compact />}
          {error && <Note tone="error">{error}</Note>}
        </div>
      )}
      <div className="results-head" role="status">
        <span className="results-count" title={title}>
          {title}
        </span>
        {response && (
          <span
            className="results-meta"
            title={labels.search.timing(response.keywordMs, response.semanticMs, response.semanticActive)}
          >
            {labels.search.resultCount(response.total)}
          </span>
        )}
        {loading && <span className="results-loading">{labels.search.loading}</span>}
        {filterCount > 0 && (
          <button className="filter-clear" onClick={clearFilters}>
            {labels.search.filterClear}
          </button>
        )}
      </div>

      <div
        className="results"
        id="search-results"
        ref={list}
        tabIndex={0}
        onKeyDown={onKeyDown}
        role="listbox"
        aria-label={labels.search.placeholder}
        aria-activedescendant={selected ? 'result-' + selected.fileId : undefined}
        aria-busy={loading}
      >
        {hits.length === 0
          ? emptyState()
          : hits.map((hit, i) => (
              <ResultRow key={hit.fileId} hit={hit} index={i} selected={selected === hit} handlers={handlers} />
            ))}
      </div>
    </section>
  );
}
