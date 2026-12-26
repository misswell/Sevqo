import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';

import type { Hit, Moment } from '../types';
import { labels } from '../i18n';
import { useBackend } from '../useBackend';
import { hasMeta } from '../scope';
import { DetailPane } from './DetailPane';
import { MomentPlayer } from './MomentPlayer';
import { SearchArea } from './SearchArea';
import { SettingsSheet } from './SettingsSheet';
import { Sidebar } from './Sidebar';
import { ModalDialog } from './ModalDialog';
import { Btn } from './ui';

export function Main(): ReactElement {
  const backend = useBackend();
  const [selected, setSelected] = useState<Hit | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => !window.matchMedia('(max-width: 1000px)').matches);
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 1000px)');
    const resize = () => setSidebarOpen(!narrow.matches);
    narrow.addEventListener('change', resize);
    return () => narrow.removeEventListener('change', resize);
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [playing, setPlaying] = useState<{ hit: Hit; moment: Moment } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const openMoment = useCallback((hit: Hit, moment: Moment) => setPlaying({ hit, moment }), []);

  const { flash, dismissFlash } = backend;
  useEffect(() => {
    if (!flash) return;
    const id = window.setTimeout(() => dismissFlash(), 4200);
    return () => window.clearTimeout(id);
  }, [flash, dismissFlash]);

  // Dialogs own their keyboard events while open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (settingsOpen || playing || backend.confirmation || e.isComposing || e.keyCode === 229) return;
      if (hasMeta(e) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playing, settingsOpen, backend.confirmation]);

  return (
    <div className={sidebarOpen ? "shell" : "shell sidebar-hidden"}>
      <Sidebar backend={backend} onOpenSettings={() => setSettingsOpen(true)} />

      <main className="middle">
        <SearchArea
          roots={backend.roots}
          semanticReady={!!backend.overview?.semanticReady}
          sidebarOpen={sidebarOpen}
          toggleSidebar={() => setSidebarOpen(v => !v)}
          blocked={settingsOpen || !!playing || !!backend.confirmation}
          indexRevision={String(backend.resultsRevision)}
          onAddFolder={() => {
            setSidebarOpen(true);
            requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.root-add input')?.focus());
          }}
          onSelect={setSelected}
          onMoment={openMoment}
          inputRef={inputRef}
        />
      </main>

      <DetailPane key={selected?.fileId} hit={selected} roots={backend.roots} onMoment={openMoment} />

      {flash ? (
        <div className={`flash flash-${flash.kind}`} role="status">
          <span>{flash.text}</span>
          <button type="button" className="flash-close" onClick={dismissFlash} aria-label={labels.common.close}>
            ×
          </button>
        </div>
      ) : null}

      {settingsOpen && backend.settings ? (
        <SettingsSheet
          settings={backend.settings}
          busy={backend.busy}
          indexing={backend.indexing}
          onClose={() => setSettingsOpen(false)}
          onSave={backend.saveSettings}
        />
      ) : null}

      {playing ? (
        <MomentPlayer
          key={`${playing.hit.fileId}-${playing.moment.startMs}`}
          hit={playing.hit}
          moment={playing.moment}
          onClose={() => setPlaying(null)}
        />
      ) : null}
      {backend.confirmation ? (
        <ModalDialog backdropClassName="confirm-backdrop" label={backend.confirmation.title}
          onRequestClose={() => backend.resolveConfirmation(false)}>
          <section className="confirm-card">
            <h2>{backend.confirmation.title}</h2>
            <p>{backend.confirmation.message}</p>
            <footer className="confirm-actions">
              <button type="button" className="btn btn-ghost" autoFocus onClick={() => backend.resolveConfirmation(false)}>
                {labels.common.cancel}
              </button>
              <Btn tone={backend.confirmation.danger ? 'danger' : 'primary'} onClick={() => backend.resolveConfirmation(true)}>
                {backend.confirmation.confirmLabel}
              </Btn>
            </footer>
          </section>
        </ModalDialog>
      ) : null}
    </div>
  );
}
