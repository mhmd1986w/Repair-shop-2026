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
  requestContactsPermission?: () => boolean | void;
}

function getNativeHardwareBridge(): NativeHardwareBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return w.AndroidHardwareBridge || w.AndroidBridge || null;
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
      const supported = 'contacts' in navigator && 'ContactsManager' in window;
      return {
        key,
        state: supported ? 'prompt' : 'unsupported',
        message: supported
          ? 'جاهز لقراءة جهات اتصال الهاتف مباشرة (Contact Picker API).'
          : 'قراءة جهات اتصال الهاتف المباشرة مدعومة على Android Chrome (يمكنك الاستيراد عبر ملفات VCF/Excel دائماً).',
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
    if (err?.name === 'NotFoundError' || err?.name === 'AbortError') {
      return { cancelled: true, error: 'تم إلغاء نافذة اختيار جهاز البلوتوث.' };
    }
    return {
      error: err?.message || 'تعذر الوصول إلى بلوتوث الجهاز. تأكد من تشغيل البلوتوث في جهازك.',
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
    if (err?.name === 'NotFoundError' || err?.name === 'AbortError') {
      return { cancelled: true, error: 'تم إلغاء نافذة اختيار جهاز USB.' };
    }
    return {
      error: err?.message || 'تعذر الوصول إلى منافذ USB. تأكد من توصيل الجهاز ومنح الإذن.',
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
    if (err?.name === 'NotFoundError' || err?.name === 'AbortError') {
      return { cancelled: true, error: 'تم إلغاء اختيار المنفذ التسلسلي.' };
    }
    return {
      error: err?.message || 'تعذر فتح المنفذ التسلسلي.',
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
          message: denied
            ? 'تم رفض صلاحية الكاميرا. اسمح بها من إعدادات الموقع/المتصفح.'
            : err?.message || 'تعذر الوصول إلى الكاميرا.',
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
          message: err?.message || 'تعذر تفعيل إشعارات النظام.',
        };
      }
    }

    case 'contacts': {
      try {
        bridge?.requestContactsPermission?.();
      } catch {}
      const contactsApi = (navigator as any).contacts;
      if (!contactsApi || typeof contactsApi.select !== 'function') {
        return {
          key,
          state: 'unsupported',
          message: 'قراءة جهات الاتصال المباشرة متوفرة في Android Chrome (استيراد الملفات متاح بدون قيود).',
        };
      }
      try {
        const selected = await contactsApi.select(['name', 'tel'], { multiple: true });
        return {
          key,
          state: 'granted',
          message: `تم الوصول الحقيقي لجهات الاتصال (${selected?.length || 0} جهة محددة).`,
        };
      } catch (err: any) {
        return {
          key,
          state: err?.name === 'AbortError' ? 'prompt' : 'denied',
          message: err?.message || 'تم إلغاء الوصول لجهات الاتصال.',
        };
      }
    }
  }
}
