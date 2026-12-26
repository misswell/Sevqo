import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type SyntheticEvent,
} from 'react';

export interface ModalDialogProps {
  backdropClassName: string;
  label: string;
  onRequestClose: () => void;
  children: ReactNode;
}

export function ModalDialog({
  backdropClassName,
  label,
  onRequestClose,
  children,
}: ModalDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const restoreFrameRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  const cancelBlockedRef = useRef(false);
  const cancelTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (!returnFocusRef.current) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && !dialog.contains(active)) {
        returnFocusRef.current = active;
      }
    }

    if (restoreFrameRef.current !== null) {
      window.cancelAnimationFrame(restoreFrameRef.current);
      restoreFrameRef.current = null;
    }
    if (!dialog.open) dialog.showModal();

    return () => {
      if (dialog.open) dialog.close();
      const returnFocus = returnFocusRef.current;
      restoreFrameRef.current = window.requestAnimationFrame(() => {
        restoreFrameRef.current = null;
        if (!dialog.isConnected && returnFocus?.isConnected) {
          returnFocus.focus({ preventScroll: true });
        }
      });
    };
  }, []);

  useEffect(
    () => () => {
      if (cancelTimerRef.current !== null) window.clearTimeout(cancelTimerRef.current);
    },
    [],
  );

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (composingRef.current || cancelBlockedRef.current) return;
    onRequestClose();
  };

  const handleKeyDownCapture = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.target instanceof Element && event.target.closest('dialog') !== event.currentTarget) return;
    if (event.key === 'Tab' && !event.nativeEvent.isComposing) {
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.getClientRects().length > 0);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first || !last) {
        event.preventDefault();
      } else if (event.shiftKey && (document.activeElement === first || !event.currentTarget.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !event.currentTarget.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (event.key !== 'Escape') return;
    const composing = composingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
    if (!composing) return;

    event.stopPropagation();
    cancelBlockedRef.current = true;
    if (cancelTimerRef.current !== null) window.clearTimeout(cancelTimerRef.current);
    cancelTimerRef.current = window.setTimeout(() => {
      cancelBlockedRef.current = false;
      cancelTimerRef.current = null;
    }, 0);
  };

  const handleBackdropMouseDown = (event: ReactMouseEvent<HTMLDialogElement>) => {
    if (event.button === 0 && event.target === event.currentTarget) onRequestClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className={backdropClassName}
      aria-label={label}
      onCancel={handleCancel}
      onKeyDownCapture={handleKeyDownCapture}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
      }}
      onMouseDown={handleBackdropMouseDown}
    >
      {children}
    </dialog>
  );
}
