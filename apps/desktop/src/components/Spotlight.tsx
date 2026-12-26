// Spotlight window: one input, one compact dropdown. Keystroke feedback comes
// from `search_keyword`; the fused `search` result replaces it ~350 ms later.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from 'react';

import { api, errorText } from '../api';
import { type Hit } from '../types';
import {
  formatDurationMs,
  fileName,
  firstMediaPath,
  parentDir,
  relativeFromNs,
  shortenPath,
  mediaKindOf,
} from '../format';
import { labels } from '../i18n';
import { useSearch } from '../useSearch';
import { useFileDrop, useFocusOnMount, useOnVisible } from '../hooks';
import { hasMeta, isMac } from '../scope';
import { setWindowSize } from '../window';
import { CloseIcon, KindIcon, SearchIcon, WindowIcon } from './Icons';
import { ModelPrompt } from './ModelPrompt';
import { Note } from './ui';

const MAX_ROWS = 8;
const BASE_HEIGHT = 60;
const MAX_HEIGHT = 560;
/** `.spot` vertical padding (6 px top + 8 px bottom) added to the card height. */
const CARD_PADDING = 14;

export function Spotlight(): ReactElement {
  const {
    query,
    changeText,
    hits,
    selected,
    selectHit,
    media,
    changeMedia,
    setComposing,
    response,
    error,
    loading,
    retry,
    setNotice,
  } = useSearch({ limit: MAX_ROWS, spotlight: true });
  const note = response?.note;
  const mediaOf = media && mediaKindOf(media);
  const active = selected ? hits.indexOf(selected) : 0;
  /** 模型提示条自己会换高度（下载中多两行进度），靠它提醒外层重算窗口高度。 */
  const [modelTick, setModelTick] = useState(0);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const inputRef = useFocusOnMount();

  const dropping = useFileDrop((paths) => {
    const found = firstMediaPath(paths);
    if (!found) return setNotice(labels.search.mediaDropIgnored);
    changeMedia(found.path);
    inputRef.current?.focus();
  });

  useOnVisible(() => {
    inputRef.current?.focus();
    retry();
  });

  // The frameless window is 60 px tall: grow it whenever there is more to show.
  // Only the card is measured (content-driven height); the outer wrapper would
  // track the window itself and the size could never shrink again.
  const measure = useCallback(() => {
    const card = cardRef.current;
    if (!card) return;
    const h = Math.min(MAX_HEIGHT, Math.max(BASE_HEIGHT, card.offsetHeight + CARD_PADDING));
    void setWindowSize(760, h);
  }, []);

  useEffect(() => {
    const id = window.setTimeout(measure, 40);
    return () => window.clearTimeout(id);
  }, [measure, hits, note, error, query, loading, media, modelTick]);

  // 必须稳定：ModelPrompt 的内容变化回调进依赖数组，每次渲染换函数身份就会自激重排。
  const bumpModel = useCallback(() => setModelTick((t) => t + 1), []);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') measure();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [measure]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, hits]);

  const open = (hit: Hit, reveal: boolean) => {
    const fn = reveal ? api.revealInFolder : api.openFile;
    fn(hit.path).catch((e) => setNotice(errorText(e)));
  };

  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!hits.length) return;
      e.preventDefault();
      const next = active + (e.key === 'ArrowDown' ? 1 : -1);
      selectHit(hits[Math.max(0, Math.min(hits.length - 1, next))]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (hits[active]) open(hits[active], hasMeta(e));
      else if (hasMeta(e)) void api.showMain();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (query || media) changeText('');
      else void api.spotlightHide();
    } else if (e.key.toLowerCase() === 'k' && hasMeta(e)) {
      e.preventDefault();
      void api.showMain();
    }
  }

  // Hide when the panel loses focus, but only after it genuinely had focus once
  // (the window is shown unfocused at launch; a stray blur must not close it).
  useEffect(() => {
    let hadFocus = document.hasFocus();
    const onFocus = () => {
      hadFocus = true;
    };
    const onBlur = () => {
      if (hadFocus) void api.spotlightHide();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const shortcut = (s: string) => (isMac() ? s : s.replace('⌘', 'Ctrl+'));
  const showList = hits.length > 0;

  return (
    <div className="spot">
      {dropping ? <div className="drop-hint">{labels.search.mediaDropHint}</div> : null}
      <div className="spot-card" ref={cardRef}>
        <div className="spot-input-row">
          <span className="spot-glyph">
            <SearchIcon size={17} />
          </span>
          <input
            ref={inputRef}
            className="spot-input"
            type="text"
            value={query}
            placeholder={labels.spotlight.placeholder}
            spellCheck={false}
            autoComplete="off"
            aria-label={labels.spotlight.placeholder}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onChange={(e) => changeText(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {loading ? <span className="spot-spinner" aria-hidden="true" /> : null}
        </div>

        {mediaOf ? (
          <div className="spot-image-chip">
            <span className="spot-image-tag">
              {mediaOf.kind === 'video' ? labels.search.videoModeTitle : labels.search.imageModeTitle}
            </span>
            <span className="spot-image-name" title={mediaOf.path}>
              {fileName(mediaOf.path)}
            </span>
            <button
              type="button"
              className="spot-image-clear"
              aria-label={labels.common.clear}
              onClick={() => {
                changeMedia(null);
                inputRef.current?.focus();
              }}
            >
              <CloseIcon size={11} />
            </button>
          </div>
        ) : null}

        {/* 缺权重时这里就是最短路径：不用去完整窗口翻侧栏。 */}
        <ModelPrompt compact onChange={bumpModel} />

        {note ? <Note>{note}</Note> : null}
        {error ? <Note tone="error">{error}</Note> : null}

        {showList ? (
          <ul className="spot-list" ref={listRef}>
            {hits.map((hit, i) => (
              <li key={hit.fileId}>
                <button
                  type="button"
                  data-index={i}
                  className={`spot-row${i === active ? ' spot-row-active' : ''}`}
                  onMouseMove={() => {
                    if (active !== i) selectHit(hit);
                  }}
                  onClick={() => open(hit, false)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    open(hit, true);
                  }}
                >
                  <span className={`spot-row-icon kind-${hit.kind}`}>
                    <KindIcon kind={hit.kind} size={15} />
                  </span>
                  <span className="spot-row-main">
                    <span className="spot-row-name">{hit.name}</span>
                    <span className="spot-row-dir">{shortenPath(parentDir(hit.path), 8, 40)}</span>
                  </span>
                  <span className="spot-row-side">
                    {hit.durationMs ? <span className="mono">{formatDurationMs(hit.durationMs)}</span> : null}
                    <span className="spot-row-time">{relativeFromNs(hit.mtimeNs)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : error ? null : (
          <p className="spot-empty">
            {loading
              ? labels.spotlight.searching
              : mediaOf || query.trim()
                ? labels.spotlight.noResult
                : shortcut(labels.spotlight.emptyQuery)}
          </p>
        )}

        <div className="spot-foot">
          <span className="spot-hints">
            <span>{labels.spotlight.hintOpen}</span>
            <span>{shortcut(labels.spotlight.hintReveal)}</span>
            <span>{shortcut(labels.spotlight.hintMain)}</span>
            <span>{labels.spotlight.hintEsc}</span>
          </span>
          <button type="button" className="spot-main-btn" onClick={() => void api.showMain()}>
            <WindowIcon size={13} />
            <span>{labels.spotlight.showMain}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
