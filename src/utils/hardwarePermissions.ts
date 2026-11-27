import {
  checkAllFilesAccessPermission,
  requestAllFilesAccessPermission,
} from './storagePermissions';
import {
  checkMicrophonePermission,
  requestMicrophonePermission,
} from './microphonePermissions';

export type HardwarePermissionKey =
  | 'storage'
  | 'camera'
  | 'microphone'
  | 'bluetooth'
  | 'usb'
  | 'serial'
  | 'notifications'
  | 'contacts';

export type HardwarePermissionState = 'granted' | 'prompt' | 'denied' | 'unsupported';

export interface HardwarePermissionInfo {
  key: HardwarePermissionKey;
  state: HardwarePermissionState;
  message: string;
  details?: string;
  fallbackAction?: 'open_contacts_import';
}

export interface DiscoveredHardwareDevice {
  id: string;
  name: string;
  transport: 'bluetooth' | 'usb' | 'serial';
  vendorId?: number;
  productId?: number;
  serialNumber?: string;
  connected?: boolean;
}

interface NativeHardwareBridge {
  requestAllHardwarePermissions?: () => boolean | void;
  requestCameraPermission?: () => boolean | void;
  requestMicrophonePermission?: () => boolean | void;
  requestBluetoothPermission?: () => boolean | void;
  requestUsbPermission?: () => boolean | void;
  requestNotificationPermission?: () => boolean | void;
  hasContactsPermission?: () => boolean;
  requestContactsPermission?: () => boolean | void;
  pickContact?: () => string | void;
  getContacts?: () => string | void;
}

let contactSelectorUnavailableInRuntime = false;

function isAndroidWebViewRuntime(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /;\s*wv\)/i.test(ua) || (/Android/i.test(ua) && /Version\/\d+\.\d+/i.test(ua));
}

function getNativeHardwareBridge(): NativeHardwareBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return w.AndroidHardwareBridge || w.AndroidContactsBridge || w.AndroidBridge || null;
}

function hasNativeContactsBridge(bridge: NativeHardwareBridge | null): boolean {
  return !!(
    bridge &&
    (typeof bridge.requestContactsPermission === 'function' ||
      typeof bridge.hasContactsPermission === 'function' ||
      typeof bridge.pickContact === 'function' ||
      typeof bridge.getContacts === 'function')
  );
}

function translateHardwareError(key: HardwarePermissionKey, err: any): string {
  const name = String(err?.name || '');
  const raw = String(err?.message || '').toLowerCase();

  if (name === 'AbortError' || raw.includes('user cancelled') || raw.includes('no device selected') || raw.includes('no port selected')) {
    if (key === 'bluetooth') return 'تم إلغاء نافذة اختيار جهاز البلوتوث.';
    if (key === 'usb') return 'تم إلغاء نافذة اختيار جهاز USB.';
    if (key === 'serial') return 'تم إلغاء اختيار المنفذ التسلسلي.';
    if (key === 'contacts') return 'تم إلغاء اختيار جهات الاتصال.';
    return 'تم إلغاء الطلب.';
  }

  if (
    name === 'SecurityError' ||
    raw.includes('permissions policy') ||
    raw.includes('disallowed') ||
    raw.includes('globally disabled') ||
    raw.includes('not supported') ||
    raw.includes('no chooser')
  ) {
    if (key === 'bluetooth') {
      return 'بيئة التشغيل الحالية لا تدعم نافذة اختيار Web Bluetooth مباشرة. يمكنك تشغيل البلوتوث من النظام أو إضافة الطابعة يدوياً.';
    }
    if (key === 'usb') {
      return 'بيئة التشغيل الحالية لا تدعم نافذة اختيار WebUSB مباشرة. يمكنك الطباعة عبر طابعة النظام الافتراضية من نفس الواجهة.';
    }
    if (key === 'serial') {
      return 'المنافذ التسلسلية (COM/Serial) متاحة فقط عبر متصفح Chrome أو Edge على الحاسوب.';
    }
    if (key === 'camera') {
      return 'تعذر فتح الكاميرا بسبب إعدادات الصلاحيات. اسمح بصلاحية الكاميرا من إعدادات التطبيق أو المتصفح.';
    }
    if (key === 'notifications') {
      return 'تعذر تفعيل الإشعارات في بيئة العرض الحالية. فعّلها من إعدادات النظام للتطبيق.';
    }
  }

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    if (key === 'camera') return 'تم رفض صلاحية الكاميرا. اسمح بها من إعدادات التطبيق أو المتصفح.';
    if (key === 'microphone') return 'تم رفض صلاحية المايكروفون. اسمح بها من إعدادات التطبيق أو المتصفح.';
    if (key === 'notifications') return 'تم رفض صلاحية الإشعارات. يمكنك تفعيلها من إعدادات التطبيق.';
    return 'لم يتم منح الصلاحية المطلوبة من النظام.';
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    if (key === 'camera') return 'لم يتم العثور على كاميرا متاحة في هذا الجهاز.';
    if (key === 'bluetooth') return 'لم يتم العثور على جهاز بلوتوث أو تم إلغاء الاختيار. تأكد من تشغيل البلوتوث.';
    if (key === 'usb') return 'لم يتم العثور على جهاز USB متصل أو تم إلغاء الاختيار.';
    if (key === 'serial') return 'لم يتم العثور على منفذ تسلسلي متصل أو تم إلغاء الاختيار.';
  }

  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'العتاد مستخدم حالياً من قِبل تطبيق آخر. أغلقه وحاول مرة أخرى.';
  }

  if (key === 'bluetooth') return 'تعذر الوصول إلى بلوتوث الجهاز. تأكد من تشغيل البلوتوث ومنح الإذن.';
  if (key === 'usb') return 'تعذر الوصول إلى منافذ USB. تأكد من توصيل الجهاز عبر الكابل.';
  if (key === 'serial') return 'تعذر فتح المنفذ التسلسلي (COM).';
  if (key === 'camera') return 'تعذر الوصول إلى الكاميرا. تأكد من تفعيل صلاحية الكاميرا.';
  if (key === 'notifications') return 'تعذر تفعيل إشعارات النظام.';
  return 'تعذر إتمام طلب الصلاحية في هذه البيئة.';
}

const BT_PRINTER_OPTIONAL_SERVICES = [
  0x18f0,
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  0x1800,
  0x1801,
  0x180a,
];

export async function checkSingleHardwarePermission(
  key: HardwarePermissionKey
): Promise<HardwarePermissionInfo> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { key, state: 'unsupported', message: 'البيئة الحالية لا تدعم فحص العتاد.' };
  }

  switch (key) {
    case 'storage': {
      const status = await checkAllFilesAccessPermission();
      return {
        key,
        state: status.state,
        message: status.message,
        details: status.directoryName,
      };
    }

    case 'microphone': {
      const micResult = await checkMicrophonePermission();
      const mapped: HardwarePermissionState = micResult.state;
      return {
        key,
        state: mapped,
        message:
          mapped === 'granted'
            ? 'صلاحية المايكروفون مفعّلة للإملاء الصوتي.'
            : mapped === 'denied'
            ? 'صلاحية المايكروفون مرفوضة في إعدادات المتصفح.'
            : mapped === 'unsupported'
            ? 'المايكروفون غير متاح في هذا المتصفح.'
            : 'جاهز لطلب صلاحية المايكروفون الحقيقية.',
      };
    }

    case 'camera': {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        return { key, state: 'unsupported', message: 'واجهة الكاميرا غير متاحة في هذا المتصفح.' };
      }
      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        try {
          const status = await navigator.permissions.query({ name: 'camera' as PermissionName });
          return {
            key,
            state: status.state as HardwarePermissionState,
            message:
              status.state === 'granted'
                ? 'صلاحية الكاميرا مفعّلة للمسح والتصوير الفوري.'
                : status.state === 'denied'
                ? 'تم رفض صلاحية الكاميرا في إعدادات المتصفح.'
                : 'جاهز لطلب صلاحية الكاميرا الحقيقية.',
          };
        } catch {
          // Fall back to enumerateDevices check
        }
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const hasLabeledCam = devices.some(d => d.kind === 'videoinput' && Boolean(d.label));
        return {
          key,
          state: hasLabeledCam ? 'granted' : 'prompt',
          message: hasLabeledCam
            ? 'صلاحية الكاميرا مفعّلة للمسح والتصوير الفوري.'
            : 'جاهز لطلب صلاحية الكاميرا الحقيقية.',
        };
      } catch {
        return { key, state: 'prompt', message: 'جاهز لطلب صلاحية الكاميرا الحقيقية.' };
      }
    }

    case 'bluetooth': {
      const bt = (navigator as any).bluetooth;
      if (!bt || typeof bt.requestDevice !== 'function') {
        return {
          key,
          state: 'unsupported',
          message: 'متصفحك الحالي لا يدعم Web Bluetooth مباشرة (يُفضّل Chrome أو Edge).',
        };
      }
      try {
        if (typeof bt.getDevices === 'function') {
          const devices = await bt.getDevices();
          if (Array.isArray(devices) && devices.length > 0) {
            return {
              key,
              state: 'granted',
              message: `تم ربط ${devices.length} جهاز بلوتوث حقيقي بنجاح.`,
              details: devices.map((d: any) => d.name || d.id).join('، '),
            };
          }
        }
      } catch {
        // Ignore getDevices errors on browsers without flag
      }
      return {
        key,
        state: 'prompt',
        message: 'جاهز للاتصال والاقتران الحقيقي بأجهزة وطابعات البلوتوث.',
      };
    }

    case 'usb': {
      const usb = (navigator as any).usb;
      if (!usb || typeof usb.requestDevice !== 'function') {
        return {
          key,
          state: 'unsupported',
          message: 'واجهة WebUSB غير متاحة في هذا المتصفح (متوفرة في Chrome وEdge وAndroid).',
        };
      }
      try {
        if (typeof usb.getDevices === 'function') {
          const devices = await usb.getDevices();
          if (Array.isArray(devices) && devices.length > 0) {
            return {
              key,
              state: 'granted',
              message: `تم منح الوصول الحقيقي لـ ${devices.length} جهاز USB متصل.`,
              details: devices
                .map((d: any) => d.productName || `USB ${d.vendorId}:${d.productId}`)
                .join('، '),
            };
          }
        }
      } catch {
        // Ignore
      }
      return {
        key,
        state: 'prompt',
        message: 'جاهز لطلب الوصول الحقيقي لأجهزة وطابعات USB.',
      };
    }

    case 'serial': {
      const serial = (navigator as any).serial;
      if (!serial || typeof serial.requestPort !== 'function') {
        return {
          key,
          state: 'unsupported',
          message: 'منافذ Serial/COM (Web Serial) متوفرة في متصفح Chrome/Edge على الحاسوب.',
        };
      }
      try {
        if (typeof serial.getPorts === 'function') {
          const ports = await serial.getPorts();
          if (Array.isArray(ports) && ports.length > 0) {
            return {
              key,
              state: 'granted',
              message: `تم منح الوصول الحقيقي لـ ${ports.length} منفذ تسلسلي (COM/Serial).`,
            };
          }
        }
      } catch {
        // Ignore
      }
      return {
        key,
        state: 'prompt',
        message: 'جاهز لطلب الوصول الحقيقي للمنافذ التسلسلية (طابعات وقارئات COM).',
      };
    }

    case 'notifications': {
      if (typeof Notification === 'undefined') {
        return { key, state: 'unsupported', message: 'إشعارات النظام غير مدعومة في هذا المتصفح.' };
      }
      const perm = Notification.permission;
      const mapped: HardwarePermissionState = perm === 'default' ? 'prompt' : (perm as HardwarePermissionState);
      return {
        key,
        state: mapped,
        message:
          mapped === 'granted'
            ? 'إشعارات النظام مفعّلة بالكامل.'
            : mapped === 'denied'
            ? 'تم رفض إشعارات النظام في إعدادات المتصفح.'
            : 'جاهز لتفعيل إشعارات النظام الحقيقية.',
      };
    }

    case 'contacts': {
      const bridge = getNativeHardwareBridge();
      if (hasNativeContactsBridge(bridge)) {
        let granted = false;
        try {
          if (typeof bridge?.hasContactsPermission === 'function') {
            granted = Boolean(bridge.hasContactsPermission());
          }
        } catch {
          granted = false;
        }
        return {
          key,
          state: granted ? 'granted' : 'prompt',
          message: granted
            ? 'صلاحية قراءة جهات الاتصال مفعّلة عبر التطبيق.'
            : 'جاهز لطلب صلاحية جهات الاتصال مباشرة من التطبيق.',
        };
      }

      if (isAndroidWebViewRuntime() || contactSelectorUnavailableInRuntime) {
        return {
          key,
          state: 'prompt',
          details: 'متاح عبر استيراد ملفات VCF / Excel',
          message:
            'تطبيق Android WebView لا يدعم نافذة اختيار جهات الاتصال المباشرة؛ يمكنك استيراد جهات الاتصال مباشرة عبر ملف VCF أو Excel من نفس الواجهة.',
          fallbackAction: 'open_contacts_import',
        };
      }

      const supported =
        'contacts' in navigator &&
        typeof (navigator as any).contacts?.select === 'function' &&
        'ContactsManager' in window;
      return {
        key,
        state: supported ? 'prompt' : 'unsupported',
        message: supported
          ? 'جاهز لقراءة جهات اتصال الهاتف مباشرة (Contact Picker API).'
          : 'قراءة جهات اتصال الهاتف المباشرة مدعومة على Android Chrome (يمكنك الاستيراد عبر ملفات VCF/Excel دائماً).',
        fallbackAction: supported ? undefined : 'open_contacts_import',
      };
    }
  }
}

export async function checkAllHardwarePermissions(): Promise<
  Record<HardwarePermissionKey, HardwarePermissionInfo>
> {
  const keys: HardwarePermissionKey[] = [
    'storage',
    'camera',
    'microphone',
    'bluetooth',
    'usb',
    'serial',
    'notifications',
    'contacts',
  ];
  const entries = await Promise.all(
    keys.map(async key => [key, await checkSingleHardwarePermission(key)] as const)
  );
  return Object.fromEntries(entries) as Record<HardwarePermissionKey, HardwarePermissionInfo>;
}

export async function requestRealBluetoothPrinter(): Promise<{
  device?: DiscoveredHardwareDevice;
  error?: string;
  cancelled?: boolean;
}> {
  const bridge = getNativeHardwareBridge();
  try {
    bridge?.requestBluetoothPermission?.();
  } catch {}

  const bt = (navigator as any).bluetooth;
  if (!bt || typeof bt.requestDevice !== 'function') {
    return {
      error: 'متصفحك لا يدعم Web Bluetooth مباشرة. استخدم Chrome/Edge أو أضف الطابعة يدوياً.',
    };
  }

  try {
    const device = await bt.requestDevice({
      acceptAllDevices: true,
      optionalServices: BT_PRINTER_OPTIONAL_SERVICES,
    });

    if (!device) {
      return { cancelled: true };
    }

    let connected = false;
    try {
      if (device.gatt && !device.gatt.connected) {
        await device.gatt.connect();
      }
      connected = Boolean(device.gatt?.connected);
    } catch {
      // Pairing/grant still succeeded even if GATT connection requires printer to be awake
      connected = false;
    }

    return {
      device: {
        id: device.id || `bt-${Date.now()}`,
        name: device.name || 'جهاز بلوتوث متصل',
        transport: 'bluetooth',
        connected,
      },
    };
  } catch (err: any) {
    const isCancelled =
      err?.name === 'AbortError' ||
      (err?.name === 'NotFoundError' && String(err?.message || '').toLowerCase().includes('cancel'));
    return {
      cancelled: isCancelled,
      error: translateHardwareError('bluetooth', err),
    };
  }
}

export async function requestRealUsbPrinter(): Promise<{
  device?: DiscoveredHardwareDevice;
  error?: string;
  cancelled?: boolean;
}> {
  const bridge = getNativeHardwareBridge();
  try {
    bridge?.requestUsbPermission?.();
  } catch {}

  const usb = (navigator as any).usb;
  if (!usb || typeof usb.requestDevice !== 'function') {
    return {
      error: 'واجهة WebUSB غير متاحة في هذا المتصفح (مدعومة في Chrome وEdge وAndroid).',
    };
  }

  try {
    const device = await usb.requestDevice({ filters: [] });
    if (!device) {
      return { cancelled: true };
    }

    return {
      device: {
        id:
          device.serialNumber ||
          `usb-${device.vendorId || 0}-${device.productId || 0}-${Date.now()}`,
        name:
          device.productName ||
          device.manufacturerName ||
          `جهاز USB (${device.vendorId}:${device.productId})`,
        transport: 'usb',
        vendorId: device.vendorId,
        productId: device.productId,
        serialNumber: device.serialNumber,
        connected: Boolean(device.opened),
      },
    };
  } catch (err: any) {
    const isCancelled = err?.name === 'AbortError' || err?.name === 'NotFoundError';
    return {
      cancelled: isCancelled,
      error: translateHardwareError('usb', err),
    };
  }
}

export async function requestRealSerialPrinter(): Promise<{
  device?: DiscoveredHardwareDevice;
  error?: string;
  cancelled?: boolean;
}> {
  const serial = (navigator as any).serial;
  if (!serial || typeof serial.requestPort !== 'function') {
    return {
      error: 'واجهة Web Serial (منافذ COM) غير مدعومة في هذا المتصفح.',
    };
  }

  try {
    const port = await serial.requestPort();
    const info = typeof port.getInfo === 'function' ? port.getInfo() : {};
    return {
      device: {
        id: `serial-${info.usbVendorId || 'com'}-${info.usbProductId || Date.now()}`,
        name: info.usbVendorId
          ? `منفذ تسلسلي USB (${info.usbVendorId}:${info.usbProductId})`
          : 'منفذ تسلسلي (COM/Serial)',
        transport: 'serial',
        vendorId: info.usbVendorId,
        productId: info.usbProductId,
        connected: true,
      },
    };
  } catch (err: any) {
    const isCancelled = err?.name === 'AbortError' || err?.name === 'NotFoundError';
    return {
      cancelled: isCancelled,
      error: translateHardwareError('serial', err),
    };
  }
}

export async function getGrantedUsbDevices(): Promise<DiscoveredHardwareDevice[]> {
  const usb = (navigator as any).usb;
  if (!usb || typeof usb.getDevices !== 'function') return [];
  try {
    const devices = await usb.getDevices();
    return (devices || []).map((device: any, idx: number) => ({
      id: device.serialNumber || `usb-${device.vendorId || 0}-${device.productId || 0}-${idx}`,
      name:
        device.productName ||
        device.manufacturerName ||
        `جهاز USB (${device.vendorId}:${device.productId})`,
      transport: 'usb' as const,
      vendorId: device.vendorId,
      productId: device.productId,
      serialNumber: device.serialNumber,
      connected: Boolean(device.opened),
    }));
  } catch {
    return [];
  }
}

export async function getGrantedBluetoothDevices(): Promise<DiscoveredHardwareDevice[]> {
  const bt = (navigator as any).bluetooth;
  if (!bt || typeof bt.getDevices !== 'function') return [];
  try {
    const devices = await bt.getDevices();
    return (devices || []).map((device: any, idx: number) => ({
      id: device.id || `bt-saved-${idx}`,
      name: device.name || 'جهاز بلوتوث مقترن',
      transport: 'bluetooth' as const,
      connected: Boolean(device.gatt?.connected),
    }));
  } catch {
    return [];
  }
}

export async function requestHardwarePermission(
  key: HardwarePermissionKey
): Promise<HardwarePermissionInfo> {
  const bridge = getNativeHardwareBridge();

  switch (key) {
    case 'storage': {
      const status = await requestAllFilesAccessPermission();
      return {
        key,
        state: status.state,
        message: status.message,
        details: status.directoryName,
      };
    }

    case 'camera': {
      try {
        bridge?.requestCameraPermission?.();
      } catch {}
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        return { key, state: 'unsupported', message: 'الكاميرا غير متاحة في هذا المتصفح.' };
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        stream.getTracks().forEach(t => t.stop());
        return {
          key,
          state: 'granted',
          message: 'تم منح صلاحية الوصول الحقيقي للكاميرا بنجاح.',
        };
      } catch (err: any) {
        const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
        return {
          key,
          state: denied ? 'denied' : 'prompt',
          message: translateHardwareError('camera', err),
        };
      }
    }

    case 'microphone': {
      try {
        bridge?.requestMicrophonePermission?.();
      } catch {}
      const res = await requestMicrophonePermission();
      return {
        key,
        state: res.state,
        message: res.granted
          ? 'تم منح صلاحية الوصول الحقيقي للمايكروفون بنجاح.'
          : res.error || 'تعذر تفعيل صلاحية المايكروفون.',
      };
    }

    case 'bluetooth': {
      const res = await requestRealBluetoothPrinter();
      if (res.device) {
        return {
          key,
          state: 'granted',
          message: `تم منح صلاحية البلوتوث وربط الجهاز: ${res.device.name}`,
          details: res.device.name,
        };
      }
      return {
        key,
        state: res.cancelled ? 'prompt' : 'bluetooth' in navigator ? 'prompt' : 'unsupported',
        message: res.error || 'لم يتم اختيار جهاز بلوتوث.',
      };
    }

    case 'usb': {
      const res = await requestRealUsbPrinter();
      if (res.device) {
        return {
          key,
          state: 'granted',
          message: `تم منح صلاحية USB وربط الجهاز: ${res.device.name}`,
          details: res.device.name,
        };
      }
      return {
        key,
        state: res.cancelled ? 'prompt' : 'usb' in navigator ? 'prompt' : 'unsupported',
        message: res.error || 'لم يتم اختيار جهاز USB.',
      };
    }

    case 'serial': {
      const res = await requestRealSerialPrinter();
      if (res.device) {
        return {
          key,
          state: 'granted',
          message: `تم منح صلاحية المنفذ التسلسلي: ${res.device.name}`,
          details: res.device.name,
        };
      }
      return {
        key,
        state: res.cancelled ? 'prompt' : 'serial' in navigator ? 'prompt' : 'unsupported',
        message: res.error || 'لم يتم اختيار منفذ تسلسلي.',
      };
    }

    case 'notifications': {
      try {
        bridge?.requestNotificationPermission?.();
      } catch {}
      if (typeof Notification === 'undefined') {
        return { key, state: 'unsupported', message: 'إشعارات النظام غير مدعومة في هذا المتصفح.' };
      }
      try {
        const perm = await Notification.requestPermission();
        return {
          key,
          state: perm === 'default' ? 'prompt' : (perm as HardwarePermissionState),
          message:
            perm === 'granted'
              ? 'تم تفعيل إشعارات النظام الحقيقية بنجاح.'
              : 'لم يتم منح صلاحية إشعارات النظام.',
        };
      } catch (err: any) {
        return {
          key,
          state: 'denied',
          message: translateHardwareError('notifications', err),
        };
      }
    }

    case 'contacts': {
      // 1. Prefer native Android bridge when provided by host app
      if (hasNativeContactsBridge(bridge)) {
        try {
          bridge?.requestContactsPermission?.();
          const grantedNow =
            typeof bridge?.hasContactsPermission === 'function'
              ? Boolean(bridge.hasContactsPermission())
              : true;
          return {
            key,
            state: grantedNow ? 'granted' : 'prompt',
            message: grantedNow
              ? 'تم تفعيل صلاحية الوصول لجهات الاتصال عبر التطبيق بنجاح.'
              : 'تم إرسال طلب صلاحية جهات الاتصال إلى النظام.',
          };
        } catch {
          return {
            key,
            state: 'prompt',
            message: 'تعذر فتح صلاحية جهات الاتصال من التطبيق؛ يمكنك الاستيراد عبر ملفات VCF أو Excel مباشرة.',
            fallbackAction: 'open_contacts_import',
          };
        }
      }

      // 2. Android WebView exposes navigator.contacts but lacks a Contact Picker UI delegate
      // and rejects with "Unable to open a contact selector"
      if (isAndroidWebViewRuntime() || contactSelectorUnavailableInRuntime) {
        return {
          key,
          state: 'prompt',
          details: 'متاح عبر استيراد ملفات VCF / Excel',
          message:
            'متصفح التطبيق الداخلي (Android WebView) لا يدعم نافذة اختيار جهات الاتصال المباشرة. يمكنك استيراد جميع جهات اتصالك مباشرة عبر ملف VCF أو Excel من الزر أدناه.',
          fallbackAction: 'open_contacts_import',
        };
      }

      const contactsApi = (navigator as any).contacts;
      if (!contactsApi || typeof contactsApi.select !== 'function') {
        return {
          key,
          state: 'unsupported',
          message: 'قراءة جهات الاتصال المباشرة غير مدعومة في هذا المتصفح؛ يمكنك استيراد جهات الاتصال عبر ملف VCF أو Excel مباشرة.',
          fallbackAction: 'open_contacts_import',
        };
      }

      try {
        let props: string[] = ['name', 'tel'];
        if (typeof contactsApi.getProperties === 'function') {
          try {
            const available: string[] = await contactsApi.getProperties();
            const filtered = props.filter(p => available.includes(p));
            if (filtered.length > 0) props = filtered;
          } catch {
            // Use default props
          }
        }

        const selected = await contactsApi.select(props, { multiple: true });
        return {
          key,
          state: 'granted',
          message: `تم الوصول الحقيقي لجهات الاتصال (${selected?.length || 0} جهة محددة).`,
        };
      } catch (err: any) {
        const rawMsg = String(err?.message || '').toLowerCase();
        const isSelectorUnavailable =
          err?.name === 'InvalidStateError' ||
          err?.name === 'SecurityError' ||
          err?.name === 'NotSupportedError' ||
          rawMsg.includes('unable to open a contact selector') ||
          rawMsg.includes('contact selector') ||
          rawMsg.includes('iframe') ||
          rawMsg.includes('top-level');

        if (isSelectorUnavailable) {
          contactSelectorUnavailableInRuntime = true;
          return {
            key,
            state: 'prompt',
            details: 'متاح عبر استيراد ملفات VCF / Excel',
            message:
              'هذه البيئة لا تدعم فتح محدد جهات اتصال الهاتف مباشرة. يمكنك استيراد جهات الاتصال بسهولة عبر ملف VCF أو Excel من نفس الواجهة.',
            fallbackAction: 'open_contacts_import',
          };
        }

        if (err?.name === 'AbortError') {
          return {
            key,
            state: 'prompt',
            message: 'تم إلغاء اختيار جهات الاتصال.',
          };
        }

        return {
          key,
          state: 'prompt',
          message: 'تعذر فتح قائمة جهات الاتصال في هذا الجهاز؛ يمكنك الاستيراد عبر ملف VCF أو Excel مباشرة.',
          fallbackAction: 'open_contacts_import',
        };
      }
    }
  }
}
