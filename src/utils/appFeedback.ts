export type AppToastVariant = 'info' | 'success' | 'warning' | 'error';

export interface AppToastPayload {
  id: string;
  message: string;
  variant: AppToastVariant;
  durationMs: number;
}

export interface AppConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  dangerous?: boolean;
}

export interface AppConfirmRequest extends AppConfirmOptions {
  resolve: (accepted: boolean) => void;
}

type ToastListener = (toast: AppToastPayload) => void;
type ConfirmListener = (req: AppConfirmRequest) => void;

const toastListeners = new Set<ToastListener>();
const confirmListeners = new Set<ConfirmListener>();

function inferToastVariant(message: string): AppToastVariant {
  const m = (message || '').trim();
  if (/^(✓|✅|✨|🎉)/.test(m) || m.includes('بنجاح')) return 'success';
  if (/^(⚠️)/.test(m) || m.includes('يرجى') || m.includes('تأكد')) return 'warning';
  if (m.includes('فشل') || m.includes('خطأ') || m.includes('تعذر') || m.includes('لا يدعم')) return 'error';
  return 'info';
}

export function showAppToast(
  message: string,
  variant?: AppToastVariant,
  durationMs = 4200
): void {
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) return;
  const payload: AppToastPayload = {
    id: `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    message: cleanMsg,
    variant: variant || inferToastVariant(cleanMsg),
    durationMs,
  };
  toastListeners.forEach((listener) => {
    try {
      listener(payload);
    } catch {
      // ignore listener error
    }
  });
}

export function requestAppConfirm(options: AppConfirmOptions | string): Promise<boolean> {
  const normalized: AppConfirmOptions =
    typeof options === 'string' ? { message: options } : options;

  if (confirmListeners.size === 0) {
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (accepted: boolean) => {
      if (settled) return;
      settled = true;
      resolve(accepted);
    };
    const firstListener = confirmListeners.values().next().value;
    if (firstListener) {
      firstListener({
        ...normalized,
        resolve: finish,
      });
    } else {
      finish(false);
    }
  });
}

export function subscribeAppToasts(listener: ToastListener): () => void {
  toastListeners.add(listener);
  return () => {
    toastListeners.delete(listener);
  };
}

export function subscribeAppConfirm(listener: ConfirmListener): () => void {
  confirmListeners.add(listener);
  return () => {
    confirmListeners.delete(listener);
  };
}
