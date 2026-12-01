import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

/** An optional button in the toast (Undo). Clicking it runs once and closes the toast. */
export type ToastAction = { label: string; run: () => void };
type Toast = { id: number; message: string; kind: 'info' | 'error' | 'success'; action?: ToastAction };
type Push = (message: string, kind?: Toast['kind'], opts?: { action?: ToastAction }) => void;
const ToastContext = createContext<Push>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback<Push>((message, kind = 'info', opts) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, message, kind, action: opts?.action }]);
    // A toast with an Undo stays a little longer, so there's time to reach the button.
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : opts?.action ? 8000 : 4500);
  }, []);
  const close = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div data-ui="toasts" className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            data-ui="toast"
            data-kind={t.kind}
            className={`pointer-events-auto rounded-lg border px-4 py-3 text-sm shadow-lg ${
              t.kind === 'error'
                ? 'border-red-800 bg-red-950 text-red-200'
                : t.kind === 'success'
                  ? 'border-emerald-800 bg-emerald-950 text-emerald-200'
                  : 'border-slate-800 bg-slate-900 text-slate-100'
            }`}
          >
            {t.action ? (
              <span className="flex items-center justify-between gap-3">
                <span>{t.message}</span>
                <button
                  type="button"
                  data-ui="toast-action"
                  className="shrink-0 rounded-md px-2 py-1 text-xs font-medium underline underline-offset-2 hover:text-accent"
                  onClick={() => {
                    close(t.id);
                    t.action!.run();
                  }}
                >
                  {t.action.label}
                </button>
              </span>
            ) : (
              t.message
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
