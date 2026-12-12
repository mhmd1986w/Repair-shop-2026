import React, { useEffect, useState, useRef } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, Info, X } from 'lucide-react';
import {
  AppConfirmRequest,
  AppToastPayload,
  subscribeAppConfirm,
  subscribeAppToasts,
} from '../utils/appFeedback';

export const AppFeedbackHost: React.FC = () => {
  const [toasts, setToasts] = useState<AppToastPayload[]>([]);
  const [confirmQueue, setConfirmQueue] = useState<AppConfirmRequest[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const unsubToast = subscribeAppToasts((toast) => {
      setToasts((prev) => [...prev.slice(-3), toast]);
      const timer = window.setTimeout(() => {
        timersRef.current.delete(toast.id);
        setToasts((prev) => prev.filter((t) => t.id !== toast.id));
      }, toast.durationMs);
      timersRef.current.set(toast.id, timer);
    });

    const unsubConfirm = subscribeAppConfirm((req) => {
      setConfirmQueue((prev) => [...prev, req]);
    });

    return () => {
      unsubToast();
      unsubConfirm();
      timersRef.current.forEach((timerId) => window.clearTimeout(timerId));
      timersRef.current.clear();
    };
  }, []);

  const dismissToast = (id: string) => {
    const t = timersRef.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  };

  const activeConfirm = confirmQueue[0] || null;

  const resolveActiveConfirm = (accepted: boolean) => {
    if (!activeConfirm) return;
    const current = activeConfirm;
    setConfirmQueue((prev) => prev.slice(1));
    current.resolve(accepted);
  };

  useEffect(() => {
    if (!activeConfirm) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        resolveActiveConfirm(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeConfirm]);

  const getToastStyles = (variant: AppToastPayload['variant']) => {
    switch (variant) {
      case 'success':
        return {
          wrap: 'bg-emerald-950/95 text-white border-emerald-700',
          icon: <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />,
        };
      case 'warning':
        return {
          wrap: 'bg-amber-950/95 text-white border-amber-700',
          icon: <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />,
        };
      case 'error':
        return {
          wrap: 'bg-rose-950/95 text-white border-rose-700',
          icon: <XCircle className="w-4 h-4 text-rose-400 shrink-0" />,
        };
      default:
        return {
          wrap: 'bg-slate-900/95 text-white border-slate-700',
          icon: <Info className="w-4 h-4 text-teal-400 shrink-0" />,
        };
    }
  };

  return (
    <>
      {toasts.length > 0 && (
        <div
          className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-sm z-[10050] flex flex-col gap-2 pointer-events-none"
          dir="rtl"
          role="status"
          aria-live="polite"
        >
          {toasts.map((toast) => {
            const st = getToastStyles(toast.variant);
            return (
              <div
                key={toast.id}
                className={`pointer-events-auto flex items-start gap-2.5 px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md text-xs font-sans font-bold leading-relaxed animate-in fade-in slide-in-from-bottom-2 duration-150 ${st.wrap}`}
              >
                <div className="mt-0.5">{st.icon}</div>
                <div className="flex-1 whitespace-pre-line">{toast.message}</div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  className="text-white/60 hover:text-white p-0.5 rounded-lg transition-colors cursor-pointer shrink-0"
                  aria-label="إغلاق"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {activeConfirm && (
        <div
          className="fixed inset-0 z-[10060] bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
          dir="rtl"
          onClick={() => resolveActiveConfirm(false)}
        >
          <div
            className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-gray-200 overflow-hidden text-right font-sans"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className={`px-5 py-4 border-b border-gray-100 flex items-center justify-between ${
                activeConfirm.dangerous ? 'bg-rose-50/70' : 'bg-slate-50'
              }`}
            >
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className={`w-5 h-5 shrink-0 ${
                    activeConfirm.dangerous ? 'text-rose-600' : 'text-amber-600'
                  }`}
                />
                <h3 className="font-extrabold text-sm text-gray-900">
                  {activeConfirm.title || 'تأكيد الإجراء'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => resolveActiveConfirm(false)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-white cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-5">
              <p className="text-xs sm:text-sm text-gray-700 leading-relaxed whitespace-pre-line font-medium">
                {activeConfirm.message}
              </p>

              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => resolveActiveConfirm(false)}
                  className="flex-1 py-2.5 px-4 rounded-xl border border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-700 font-bold text-xs transition-colors cursor-pointer"
                >
                  {activeConfirm.cancelText || 'إلغاء'}
                </button>
                <button
                  type="button"
                  onClick={() => resolveActiveConfirm(true)}
                  className={`flex-1 py-2.5 px-4 rounded-xl text-white font-bold text-xs shadow-md transition-colors cursor-pointer ${
                    activeConfirm.dangerous
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-teal-600 hover:bg-teal-700'
                  }`}
                >
                  {activeConfirm.confirmText || 'تأكيد'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
