// Shared backend state for the main window: everything the sidebar needs,
// kept fresh from events plus a slow poll (events can be missed while hidden).
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  api,
  errorText,
  onIndexProgress,
  onModelState,
  onModelProgress,
  onUpdateState,
  onWatchChange,
} from './api';
import { labels } from './i18n';
import type {
  DownloadProgress,
  IndexMode,
  ModelInfo,
  ModelStatePayload,
  Overview,
  Progress,
  Root,
  Settings,
  UpdateEvent,
  UpdateInfo,
  WatchChange,
} from './types';
import { invalidateFileCache, useInterval, useOnVisible } from './hooks';

const idleProgress: Progress = {
  phase: 'idle',
  discovered: 0,
  queued: 0,
  done: 0,
  failed: 0,
  skipped: 0,
  totalEstimate: 0,
  current: null,
  imagesPerMin: 0,
  elapsedS: 0,
  message: null,
};

// 与后端 progress_snapshot 的降级集合保持一致：这三相只有在真的在跑时才成立。
const isRunning = (p: Progress): boolean => p.phase === 'indexing' || p.phase === 'scanning' || p.phase === 'paused';

const statsRevision = (s: Overview): string =>
  [s.files, s.bytes, s.vectors, s.clips, s.chunks, s.roots, s.pending, s.done, s.failed, s.skipped].join(':');

export interface Flash {
  id: number;
  text: string;
  kind: 'info' | 'ok' | 'error';
}

interface Confirmation {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  action: () => Promise<void>;
}

export interface Backend {
  settings: Settings | null;
  overview: Overview | null;
  model: ModelInfo | null;
  roots: Root[];
  progress: Progress;
  download: DownloadProgress | null;
  modelState: ModelStatePayload | null;
  update: UpdateEvent | null;
  version: string | null;
  changes: WatchChange[];
  bootError: string | null;
  busy: boolean;
  indexing: boolean;
  resultsRevision: number;
  updateBusy: boolean;
  flash: Flash | null;
  confirmation: Confirmation | null;
  resolveConfirmation: (confirmed: boolean) => void;
  dismissFlash: () => void;
  toggleSpotlight: () => Promise<void>;
  refreshAll: () => Promise<void>;
  saveSettings: (next: Settings) => Promise<string | null>;
  addRoot: (path: string, label?: string) => Promise<boolean>;
  removeRoot: (root: Root) => Promise<void>;
  toggleRoot: (root: Root, enabled: boolean) => Promise<void>;
  rescan: (rootId?: number | null) => Promise<void>;
  startIndex: (opts: { mode: IndexMode; maxFiles?: number | null }) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  cancel: () => Promise<void>;
  rebuild: (clearVectors: boolean) => Promise<void>;
  backfill: () => Promise<void>;
  compact: () => Promise<void>;
  restartWatch: () => Promise<void>;
  downloadModel: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  verifyModel: () => Promise<void>;
  checkUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
  cancelUpdate: () => Promise<void>;
}

export function useBackend(): Backend {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [model, setModel] = useState<ModelInfo | null>(null);
  const [roots, setRoots] = useState<Root[]>([]);
  const [progress, setProgress] = useState<Progress>(idleProgress);
  const [download, setDownload] = useState<DownloadProgress | null>(null);
  const [modelState, setModelState] = useState<ModelStatePayload | null>(null);
  const [update, setUpdate] = useState<UpdateEvent | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [changes, setChanges] = useState<WatchChange[]>([]);
  const [resultsRevision, setResultsRevision] = useState(0);
  const [bootError, setBootError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const confirmationRef = useRef<Confirmation | null>(null);

  const requestConfirmation = useCallback((next: Confirmation) => {
    if (confirmationRef.current) return;
    confirmationRef.current = next;
    setConfirmation(next);
  }, []);

  const resolveConfirmation = useCallback((confirmed: boolean) => {
    const pending = confirmationRef.current;
    if (!pending) return;
    confirmationRef.current = null;
    setConfirmation(null);
    if (confirmed) void pending.action();
  }, []);

  const flashSeq = useRef(0);
  const refreshSeq = useRef(0);
  const progressSeq = useRef(0);
  const lastStats = useRef<Overview | null>(null);
  const buffered = useRef<Progress | null>(null);
  const downloadEventSeq = useRef(0);
  const busyCount = useRef(0);
  const updateBusyCount = useRef(0);
  const updateCheckSeq = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const say = useCallback((text: string, kind: Flash['kind'] = 'info') => {
    if (!alive.current) return;
    flashSeq.current += 1;
    setFlash({ id: flashSeq.current, text, kind });
  }, []);

  const dismissFlash = useCallback(() => setFlash(null), []);

  const toggleSpotlight = useCallback(async () => {
    try {
      await api.spotlightToggle();
    } catch (e) {
      say(errorText(e), 'error');
    }
  }, [say]);

  const refreshAll = useCallback(async (onStats?: (current: Overview, previous: Overview | null) => void) => {
    if (!alive.current) return;
    const seq = ++refreshSeq.current;
    const downloadSeq = downloadEventSeq.current;
    const progressVersion = progressSeq.current;
    const [stats, info, rs, st, pr] = await Promise.allSettled([
      api.stats(),
      api.modelStatus(),
      api.listRoots(),
      api.getSettings(),
      api.indexProgress(),
    ]);
    if (!alive.current || seq !== refreshSeq.current) return;
    const failures: string[] = [];
    if (stats.status === 'fulfilled') {
      const previous = lastStats.current;
      lastStats.current = stats.value;
      setOverview(stats.value);
      onStats?.(stats.value, previous);
    } else failures.push(errorText(stats.reason));
    if (info.status === 'fulfilled') {
      setModel(info.value);
      // 下载早就停了、进度帧却因窗口隐藏没收到收尾那一帧：以 `downloading` 为准清掉。
      if (!info.value.downloading && downloadSeq === downloadEventSeq.current) setDownload(null);
    } else failures.push(errorText(info.reason));
    if (rs.status === 'fulfilled') setRoots(rs.value);
    else failures.push(errorText(rs.reason));
    if (st.status === 'fulfilled') setSettings(st.value);
    else failures.push(errorText(st.reason));
    // A newer push wins. Otherwise accept a snapshot even within the same phase
    // (including a missed pause/resume event or initial idle counters).
    if (pr.status === 'fulfilled') {
      if (progressVersion === progressSeq.current) {
        buffered.current = null;
        setProgress(pr.value);
      }
    } else failures.push(errorText(pr.reason));
    setBootError(failures.length > 0 ? failures[0] : null);
  }, []);

  // ------------------------------------------------------------------ events
  const resultsTimer = useRef<number | null>(null);
  const changedFileIds = useRef(new Set<number>());
  const refreshOverview = useRef(false);
  const scheduleResultsRefresh = useCallback((updateOverview = true) => {
    refreshOverview.current ||= updateOverview;
    if (resultsTimer.current != null) return;
    resultsTimer.current = window.setTimeout(() => {
      resultsTimer.current = null;
      if (!alive.current) return;
      for (const id of changedFileIds.current) invalidateFileCache(id);
      changedFileIds.current.clear();
      setResultsRevision((revision) => revision + 1);
      if (refreshOverview.current) void refreshAll();
      refreshOverview.current = false;
    }, 350);
  }, [refreshAll]);

  const flushTimer = useRef<number | null>(null);
  const onProgressEvent = useCallback((p: Progress) => {
    progressSeq.current += 1;
    // Inspect raw frames before UI throttling: a whole run can finish within 180 ms.
    if (p.phase === 'idle') scheduleResultsRefresh();
    buffered.current = p;
    if (flushTimer.current != null) return;
    flushTimer.current = window.setTimeout(() => {
      flushTimer.current = null;
      if (buffered.current && alive.current) setProgress(buffered.current);
    }, 180);
  }, [scheduleResultsRefresh]);

  useEffect(() => {
    const unsubs: Array<Promise<() => void>> = [
      onModelProgress((p) => {
        if (!alive.current) return;
        downloadEventSeq.current += 1;
        setDownload(p);
      }),
      onModelState((s) => {
        if (!alive.current) return;
        setModelState(s);
        setDownload(null);
        if (s.note) say(s.note, s.ready ? 'ok' : 'info');
        void refreshAll();
      }),
      onWatchChange((c) => {
        if (!alive.current) return;
        // 磁盘上的缩略图已被新内容覆盖：丢掉缓存，否则重查一次拿到的还是改之前的那张。
        if (c.applied === 'index' || c.applied === 'removed' || c.applied === 'rescan') {
          if (c.fileId != null) changedFileIds.current.add(c.fileId);
          scheduleResultsRefresh();
        }
        setChanges((prev) => [c, ...prev].slice(0, 8));
      }),
      onUpdateState((e) => {
        if (alive.current) setUpdate(e);
      }),
    ];
    const off = onIndexProgress(onProgressEvent);
    return () => {
      void off.then((f) => f());
      for (const p of unsubs) void p.then((f) => f());
    };
  }, [onProgressEvent, refreshAll, say, scheduleResultsRefresh]);

  useEffect(() => {
    void refreshAll();
    return () => {
      if (flushTimer.current != null) {
        window.clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
      buffered.current = null;
      if (resultsTimer.current != null) window.clearTimeout(resultsTimer.current);
      resultsTimer.current = null;
      changedFileIds.current.clear();
      refreshOverview.current = false;
    };
  }, [refreshAll]);

  // 藏起来的这段时间里事件可能整条没收到、轮询也被限速：回到屏幕上就重新问一遍真实状态。
  useOnVisible(() => {
    void refreshAll();
    scheduleResultsRefresh(false);
  });
  // 版本号和"启动后台检查已经跑完"的结果各问一次：放进轮询里会把下载进度条冲回零。
  useEffect(() => {
    void (async () => {
      const [v, pending] = await Promise.allSettled([api.appVersion(), api.pendingUpdate()]);
      if (!alive.current) return;
      if (v.status === 'fulfilled') setVersion(v.value);
      if (pending.status === 'fulfilled' && pending.value) {
        const info: UpdateInfo | null = pending.value;
        setUpdate((prev) => prev ?? { state: 'available', info, percent: null, downloaded: null, total: null, error: null });
      }
    })();
  }, []);

  // 暂停也还在跑：这段时间必须继续校准，否则取消/恢复后的状态只能等下一轮。
  const active = isRunning(progress) || !!model?.downloading || !!download;
  useInterval(
    () => {
      void refreshAll((current, previous) => {
        if (previous && statsRevision(current) !== statsRevision(previous)) scheduleResultsRefresh(false);
      });
    },
    active ? 4000 : 15000,
  );

  // ------------------------------------------------------------------ actions
  const run = useCallback(
    async (fn: () => Promise<unknown>, ok?: (v: unknown) => string | null): Promise<boolean> => {
      busyCount.current += 1;
      setBusy(true);
      try {
        const v = await fn();
        const msg = ok ? ok(v) : null;
        if (msg) say(msg, 'ok');
        await refreshAll();
        return true;
      } catch (e) {
        say(errorText(e), 'error');
        return false;
      } finally {
        busyCount.current = Math.max(0, busyCount.current - 1);
        if (alive.current) setBusy(busyCount.current > 0);
      }
    },
    [refreshAll, say],
  );

  const saveSettings = useCallback(
    async (next: Settings): Promise<string | null> => {
      busyCount.current += 1;
      setBusy(true);
      try {
        const s = await api.setSettings(next);
        if (!alive.current) return null;
        setSettings(s);
        say(labels.settings.saved, 'ok');
        await refreshAll();
        return null;
      } catch (e) {
        // 设置面板盖住 flash 提示，失败原因必须回到面板里显示。
        return errorText(e);
      } finally {
        busyCount.current = Math.max(0, busyCount.current - 1);
        if (alive.current) setBusy(busyCount.current > 0);
      }
    },
    [refreshAll, say],
  );

  const addRoot = useCallback(
    (path: string, label?: string): Promise<boolean> => {
      return run(() => api.addRoot(path, label), (r) => {
        const root = r as Root;
        return labels.flash.added(root.label || root.path);
      });
    },
    [run],
  );

  const removeRoot = useCallback(
    async (root: Root) => {
      requestConfirmation({
        title: labels.roots.removeTitle,
        message: labels.roots.confirmRemove(root.label || root.path),
        confirmLabel: labels.common.remove,
        danger: true,
        action: async () => { await run(() => api.removeRoot(root.id), (n) => labels.flash.removed(n as number)); },
      });
    },
    [requestConfirmation, run],
  );

  const toggleRoot = useCallback(
    async (root: Root, enabled: boolean) => {
      await run(() => api.setRootEnabled(root.id, enabled));
    },
    [run],
  );

  const rescan = useCallback(
    async (rootId?: number | null) => {
      await run(() => api.rescan(rootId), (r) => {
        const rep = r as { queued: number };
        return labels.flash.scan(rep.queued);
      });
    },
    [run],
  );

  const startIndex = useCallback(
    async (opts: { mode: IndexMode; maxFiles?: number | null }) => {
      await run(
        async () => {
          const result = await api.indexStart(opts);
          if (alive.current) setProgress((p) => ({ ...p, phase: 'indexing', message: null }));
          return result;
        },
        () => labels.flash.indexStart,
      );
    },
    [run],
  );

  const pause = useCallback(async () => {
    await run(() => api.indexPause(), () => labels.flash.paused);
  }, [run]);

  const resume = useCallback(async () => {
    await run(() => api.indexResume(), () => labels.flash.resumed);
  }, [run]);

  const cancel = useCallback(async () => {
    await run(() => api.indexCancel(), () => labels.flash.cancelled);
  }, [run]);

  const rebuild = useCallback(
    async (clearVectors: boolean) => {
      const action = async () => {
        invalidateFileCache();
        await run(() => api.rebuildIndex(clearVectors), (n) => labels.flash.rebuilt(n as number));
      };
      if (clearVectors) {
        requestConfirmation({ title: labels.index.rebuildVectors, message: labels.index.confirmClearVectors,
          confirmLabel: labels.index.rebuildVectors, danger: true, action });
      } else await action();
    },
    [requestConfirmation, run],
  );

  const backfill = useCallback(async () => {
    await run(() => api.backfillVectors(), (n) => labels.flash.backfill(n as number));
  }, [run]);

  const compact = useCallback(async () => {
    await run(() => api.compactVectors(), (n) => labels.flash.compact(n as number));
  }, [run]);

  const restartWatch = useCallback(async () => {
    // 旧监听器的日志对新监听器没有意义，先清空再重启。
    setChanges([]);
    await run(() => api.watchRestart(), (n) => labels.flash.watchRestart(n as number));
  }, [run]);

  const downloadModel = useCallback(async () => {
    await run(
      () => {
        setDownload(null);
        return api.modelDownloadStart();
      },
      () => labels.model.downloading,
    );
  }, [run]);

  const cancelDownload = useCallback(async () => {
    await run(() => api.modelDownloadCancel(), () => labels.model.paused);
  }, [run]);

  const verifyModel = useCallback(async () => {
    await run(() => api.modelVerify(), (v) => `${labels.flash.verifyingDone}：${String(v ?? '')}`);
  }, [run]);

  // 更新有自己的 busy：一个安装包要下几分钟，不该把整条侧栏冻住。
  const checkUpdate = useCallback(async () => {
    const seq = ++updateCheckSeq.current;
    updateBusyCount.current += 1;
    setUpdateBusy(true);
    try {
      const info = await api.checkForUpdate();
      if (!alive.current || seq !== updateCheckSeq.current) return;
      say(info ? labels.flash.updateAvailable(info.version) : labels.flash.updateUpToDate, 'ok');
    } catch (e) {
      if (alive.current && seq === updateCheckSeq.current) say(errorText(e), 'error');
    } finally {
      updateBusyCount.current = Math.max(0, updateBusyCount.current - 1);
      if (alive.current) setUpdateBusy(updateBusyCount.current > 0);
    }
  }, [say]);

  const installUpdate = useCallback(async () => {
    requestConfirmation({ title: labels.update.install, message: labels.update.restartHint,
      confirmLabel: labels.update.install,
      action: async () => { await api.installUpdate().catch((e) => say(errorText(e), 'error')); },
    });
  }, [requestConfirmation, say]);

  const cancelUpdate = useCallback(async () => {
    try {
      await api.cancelUpdate();
      say(labels.flash.updateCancelled, 'info');
    } catch (e) {
      say(errorText(e), 'error');
    }
  }, [say]);

  return {
    settings,
    overview,
    model,
    roots,
    progress,
    download,
    modelState,
    update,
    version,
    changes,
    bootError,
    busy,
    indexing: isRunning(progress),
    resultsRevision,
    updateBusy,
    flash,
    confirmation,
    resolveConfirmation,
    dismissFlash,
    toggleSpotlight,
    refreshAll,
    saveSettings,
    addRoot,
    removeRoot,
    toggleRoot,
    rescan,
    startIndex,
    pause,
    resume,
    cancel,
    rebuild,
    backfill,
    compact,
    restartWatch,
    downloadModel,
    cancelDownload,
    verifyModel,
    checkUpdate,
    installUpdate,
    cancelUpdate,
  };
}
