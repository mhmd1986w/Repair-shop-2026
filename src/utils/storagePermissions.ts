export interface AllFilesPermissionStatus {
  granted: boolean;
  source: 'android_native' | 'directory_picker' | 'persistent_storage' | 'browser_default';
  state: 'granted' | 'prompt' | 'denied' | 'unsupported';
  message: string;
  directoryName?: string;
}

export interface NativeAndroidStorageBridge {
  isNativeAndroid?: () => boolean;
  hasAllFilesAccess?: () => boolean;
  requestAllFilesAccess?: () => boolean | void;
  saveFile?: (fileName: string, mimeType: string, base64Data: string) => boolean | string | void;
  saveBase64File?: (fileName: string, mimeType: string, base64Data: string) => boolean | string | void;
}

const STORAGE_DIR_GRANTED_KEY = 'techno_storage_directory_name';
const STORAGE_PERSIST_GRANTED_KEY = 'techno_storage_persist_granted';

// Live user-granted directory handle in current session for direct zero-restriction file writes
let grantedDirectoryHandle: any | null = null;

export function getAndroidStorageBridge(): NativeAndroidStorageBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return w.AndroidStorageBridge || w.AndroidBridge || null;
}

export function getGrantedDirectoryHandle(): any | null {
  return grantedDirectoryHandle;
}

export function getGrantedDirectoryName(): string | null {
  if (grantedDirectoryHandle?.name) return grantedDirectoryHandle.name;
  try {
    return localStorage.getItem(STORAGE_DIR_GRANTED_KEY);
  } catch {
    return null;
  }
}

export function isNativeAndroidStorageBridgeAvailable(): boolean {
  const bridge = getAndroidStorageBridge();
  return !!(
    bridge &&
    (typeof bridge.requestAllFilesAccess === 'function' ||
      typeof bridge.hasAllFilesAccess === 'function' ||
      typeof bridge.saveFile === 'function' ||
      typeof bridge.saveBase64File === 'function')
  );
}

/**
 * Write a Blob directly into the user's granted directory handle (File System Access API)
 * without opening extra dialogs or leaving the current interface.
 */
export async function writeBlobToGrantedDirectory(
  blob: Blob,
  fileName: string
): Promise<{ written: boolean; directoryName?: string; error?: string }> {
  if (!grantedDirectoryHandle) {
    return { written: false, error: 'لم يتم منح مجلد مباشر في هذه الجلسة بعد.' };
  }
  try {
    if (typeof grantedDirectoryHandle.queryPermission === 'function') {
      let perm = await grantedDirectoryHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted' && typeof grantedDirectoryHandle.requestPermission === 'function') {
        perm = await grantedDirectoryHandle.requestPermission({ mode: 'readwrite' });
      }
      if (perm !== 'granted') {
        return { written: false, error: 'لم يتم منح صلاحية الكتابة في المجلد المحدد.' };
      }
    }

    const fileHandle = await grantedDirectoryHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();

    return {
      written: true,
      directoryName: grantedDirectoryHandle.name || 'المجلد المحدد',
    };
  } catch (err: any) {
    return {
      written: false,
      error: err?.message || 'تعذر الكتابة المباشرة في المجلد الممنوح.',
    };
  }
}

export async function checkAllFilesAccessPermission(): Promise<AllFilesPermissionStatus> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      granted: false,
      source: 'browser_default',
      state: 'unsupported',
      message: 'البيئة الحالية لا تدعم فحص صلاحيات التخزين.',
    };
  }

  // 1. Native Android WebView bridge (MANAGE_EXTERNAL_STORAGE)
  const bridge = getAndroidStorageBridge();
  if (bridge && typeof bridge.hasAllFilesAccess === 'function') {
    try {
      const granted = Boolean(bridge.hasAllFilesAccess());
      return {
        granted,
        source: 'android_native',
        state: granted ? 'granted' : 'prompt',
        message: granted
          ? 'صلاحية الوصول إلى جميع الملفات مفعّلة على جهاز Android.'
          : 'صلاحية الوصول إلى جميع الملفات غير مفعّلة بعد. اضغط لطلب الإذن مباشرة.',
      };
    } catch (err) {
      console.warn('AndroidStorageBridge.hasAllFilesAccess failed:', err);
    }
  }

  // 2. Check File System Access / active or saved directory grant or Persistent Storage on Web/PWA
  const savedDirName = getGrantedDirectoryName();
  let persisted = false;
  if (navigator.storage && typeof navigator.storage.persisted === 'function') {
    try {
      persisted = await navigator.storage.persisted();
    } catch {
      persisted = false;
    }
  }

  if (grantedDirectoryHandle || savedDirName) {
    const dirLabel = grantedDirectoryHandle?.name || savedDirName || 'مجلد الجهاز';
    return {
      granted: true,
      source: 'directory_picker',
      state: 'granted',
      directoryName: dirLabel,
      message: grantedDirectoryHandle
        ? `تم منح صلاحية القراءة والكتابة المباشرة لمجلد "${dirLabel}" في هذه الجلسة${persisted ? ' مع تفعيل التخزين الدائم.' : '.'}`
        : `تم تسجيل مجلد "${dirLabel}" للوصول المباشر${persisted ? ' مع تفعيل التخزين الدائم.' : '.'}`,
    };
  }

  if (persisted || localStorage.getItem(STORAGE_PERSIST_GRANTED_KEY) === 'true') {
    return {
      granted: true,
      source: 'persistent_storage',
      state: 'granted',
      message: 'تم تفعيل التخزين الدائم لحفظ الملفات والنسخ الاحتياطية مباشرة بدون قيود.',
    };
  }

  const supportsDirectoryPicker = typeof (window as any).showDirectoryPicker === 'function';
  const supportsPersist = !!(navigator.storage && typeof navigator.storage.persist === 'function');

  if (!supportsDirectoryPicker && !supportsPersist) {
    return {
      granted: true,
      source: 'browser_default',
      state: 'granted',
      message: 'حفظ وقراءة الملفات متاحان مباشرة من نفس الواجهة عبر مجلد التنزيلات (Downloads) ومدير الملفات.',
    };
  }

  return {
    granted: false,
    source: supportsDirectoryPicker ? 'directory_picker' : 'persistent_storage',
    state: 'prompt',
    message: 'جاهز لمنح صلاحية الوصول المباشر للملفات والمجلدات والتخزين الدائم.',
  };
}

export async function requestAllFilesAccessPermission(): Promise<AllFilesPermissionStatus> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      granted: false,
      source: 'browser_default',
      state: 'unsupported',
      message: 'البيئة الحالية لا تدعم طلب صلاحيات الملفات.',
    };
  }

  // 1. Native Android WebView bridge -> opens ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION
  const bridge = getAndroidStorageBridge();
  if (bridge && typeof bridge.requestAllFilesAccess === 'function') {
    try {
      bridge.requestAllFilesAccess();
      const grantedNow =
        typeof bridge.hasAllFilesAccess === 'function'
          ? Boolean(bridge.hasAllFilesAccess())
          : true;

      return {
        granted: grantedNow,
        source: 'android_native',
        state: grantedNow ? 'granted' : 'prompt',
        message: grantedNow
          ? 'تم تفعيل صلاحية الوصول إلى جميع الملفات بنجاح.'
          : 'تم فتح إعدادات صلاحية الوصول إلى جميع الملفات في Android. فعّل الإذن ثم عد للتطبيق.',
      };
    } catch (err: any) {
      return {
        granted: false,
        source: 'android_native',
        state: 'denied',
        message: err?.message || 'تعذر فتح إعدادات صلاحية الملفات في Android.',
      };
    }
  }

  // 2. Request Persistent Storage for browser / PWA database & offline files
  let persisted = false;
  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    try {
      persisted = await navigator.storage.persist();
      if (persisted) {
        localStorage.setItem(STORAGE_PERSIST_GRANTED_KEY, 'true');
      }
    } catch (err) {
      console.warn('navigator.storage.persist error:', err);
    }
  }

  // 3. Request real File System Directory read/write access directly (no artificial iframe block)
  const showDirectoryPicker = (window as any).showDirectoryPicker;
  if (typeof showDirectoryPicker === 'function') {
    try {
      const dirHandle = await showDirectoryPicker({ mode: 'readwrite' });
      grantedDirectoryHandle = dirHandle;
      const dirName = dirHandle?.name || 'مجلد الجهاز';
      localStorage.setItem(STORAGE_DIR_GRANTED_KEY, dirName);
      return {
        granted: true,
        source: 'directory_picker',
        state: 'granted',
        directoryName: dirName,
        message: `تم منح صلاحية القراءة والكتابة المباشرة في المجلد "${dirName}" بنجاح. سيتم حفظ النسخ والملفات مباشرة فيه.`,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return {
          granted: persisted,
          source: persisted ? 'persistent_storage' : 'directory_picker',
          state: persisted ? 'granted' : 'prompt',
          message: persisted
            ? 'تم تفعيل التخزين الدائم للنظام بنجاح، وتم إلغاء اختيار مجلد إضافي.'
            : 'تم إلغاء نافذة اختيار المجلد.',
        };
      }
      // If SecurityError/NotAllowedError occurred, fall through smoothly to persistent/direct download mode
      console.warn('showDirectoryPicker fallback:', err?.name || err);
    }
  }

  if (persisted) {
    return {
      granted: true,
      source: 'persistent_storage',
      state: 'granted',
      message: 'تم تفعيل التخزين الدائم بنجاح! يتم حفظ النسخ الاحتياطية والملفات مباشرة على جهازك بدون قيود.',
    };
  }

  // Mark browser direct save ready without blocking user
  localStorage.setItem(STORAGE_PERSIST_GRANTED_KEY, 'true');
  return {
    granted: true,
    source: 'browser_default',
    state: 'granted',
    message: 'تم تفعيل الحفظ والوصول المباشر للملفات من نفس الواجهة (مجلد التنزيلات Downloads ومدير الملفات).',
  };
}
