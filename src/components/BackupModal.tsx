import React, { useState, useRef, useEffect } from 'react';
import { Download, Upload, CheckSquare, FileJson, FileSpreadsheet, X, AlertTriangle, RefreshCw, HardDrive, ShieldCheck } from 'lucide-react';
import * as XLSX from 'xlsx';
import { dbService, LocalStorageDB } from '../lib/firebase';
import { isContactOrder } from '../types';
import { saveFileToDeviceSync, excelWorkbookToBlobAndDataUrl, SaveFileResult } from '../utils/fileSaver';
import { AllFilesPermissionStatus, checkAllFilesAccessPermission, requestAllFilesAccessPermission } from '../utils/storagePermissions';
import { BackupExportResultView } from './BackupExportResultView';

const PROTECTED_SESSION_KEYS = new Set([
  'isAppAuthenticated',
  'appCurrentUser',
  'appUsersList',
  'app_registered_accounts',
  'lastLoginEmail',
  'techno_device_uid',
  'appLoginUsername',
  'appLoginPassword',
]);

const normalizeImportedOrderRow = (raw: any, index: number, isContact: boolean) => {
  if (!raw || typeof raw !== 'object') return null;
  const rawId = raw.id ?? raw['رقم الطلب'] ?? raw['المعرف'];
  const rawName = raw.customerName ?? raw['العميل'] ?? raw['اسم العميل'] ?? raw['الاسم'] ?? '';
  const rawPhone = raw.customerPhone ?? raw['الهاتف'] ?? raw['رقم الهاتف'] ?? '';

  if (
    String(rawId || '').trim() === 'لا توجد طلبات' ||
    String(rawName || '').trim() === 'لا توجد أسماء'
  ) {
    return null;
  }

  const now = Date.now();
  const id = String(
    rawId || `${isContact ? 'CNT' : 'ORD'}-${now}-${index}-${Math.random().toString(36).slice(2, 6)}`
  ).trim();
  if (!id) return null;

  const customerName = String(rawName || '').trim();
  const customerPhone = String(rawPhone || '').trim();
  if (!raw.id && !customerName && !customerPhone) return null;

  return {
    ...raw,
    id,
    customerName: customerName || customerPhone || 'بدون اسم',
    customerPhone,
    deviceType: String(raw.deviceType ?? raw['نوع الجهاز'] ?? (isContact ? 'جهة اتصال' : 'أخرى')),
    brandModel: String(raw.brandModel ?? raw['الماركة والموديل'] ?? (isContact ? 'مستورد من النسخة الاحتياطية' : '')),
    serialNumber: String(raw.serialNumber ?? raw['الرقم التسلسلي'] ?? ''),
    faultDescription: String(raw.faultDescription ?? raw['وصف العطل'] ?? (isContact ? 'جهة اتصال مستوردة' : '')),
    estimatedCost: Number(raw.estimatedCost ?? raw['التكلفة المتوقعة']) || 0,
    status: String(raw.status ?? raw['الحالة'] ?? 'received'),
    createdAt: Number(raw.createdAt) || now + index,
    updatedAt: Number(raw.updatedAt) || now + index,
    statusHistory: Array.isArray(raw.statusHistory) ? raw.statusHistory : [],
    ...(Array.isArray(raw.photos) ? { photos: raw.photos } : {}),
    ...(Array.isArray(raw.customVariables) ? { customVariables: raw.customVariables } : {}),
  };
};

interface BackupModalProps {
  onClose: () => void;
  onSuccess: () => void;
}

export const BackupModal: React.FC<BackupModalProps> = ({ onClose, onSuccess }) => {
  const [mode, setMode] = useState<'select' | 'export' | 'import'>('select');
  const [exportFormat, setExportFormat] = useState<'json' | 'excel'>('json');
  
  // Selections
  const [selSettings, setSelSettings] = useState(true);
  const [selCenterInfo, setSelCenterInfo] = useState(true);
  const [selContacts, setSelContacts] = useState(true); // الاسماء
  const [selOrders, setSelOrders] = useState(true); // العملاء/طلبات الصيانة
  const [selTemplates, setSelTemplates] = useState(true); // الرسائل
  const [selLogs, setSelLogs] = useState(true); // الاشعارات/الاشارات
  
  // Export status states
  const [isExporting, setIsExporting] = useState(false);
  const [exportResult, setExportResult] = useState<SaveFileResult | null>(null);
  const [exportBlob, setExportBlob] = useState<{ blob: Blob; mime: string; name: string } | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [allFilesStatus, setAllFilesStatus] = useState<AllFilesPermissionStatus | null>(null);
  const [isRequestingFilesPerm, setIsRequestingFilesPerm] = useState(false);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    const refresh = () => {
      checkAllFilesAccessPermission().then(setAllFilesStatus).catch(() => {});
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const toggleAll = (val: boolean) => {
    setSelSettings(val);
    setSelCenterInfo(val);
    setSelContacts(val);
    setSelOrders(val);
    setSelTemplates(val);
    setSelLogs(val);
  };

  const handleExport = async () => {
    setExportNotice(null);
    setExportResult(null);
    setIsExporting(true);

    try {
      const dataToExport: any = {};
      
      const allOrders = await dbService.getOrders();
      const contactOrders = allOrders.filter(o => isContactOrder(o));
      const maintenanceOrders = allOrders.filter(o => !isContactOrder(o));
      
      if (selSettings) {
        // Collect all localStorage keys that are settings
        const settings: any = {};
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && !key.startsWith('db_') && !PROTECTED_SESSION_KEYS.has(key) && key !== 'centerName' && key !== 'centerMobile' && key !== 'notification_templates') {
            settings[key] = localStorage.getItem(key);
          }
        }
        dataToExport.settings = settings;
      }
      
      if (selCenterInfo) {
        dataToExport.centerInfo = {
          centerName: localStorage.getItem('centerName') || '',
          centerMobile: localStorage.getItem('centerMobile') || ''
        };
      }
      
      if (selContacts) {
        dataToExport.contacts = contactOrders;
      }
      
      if (selOrders) {
        dataToExport.orders = maintenanceOrders;
      }
      
      if (selTemplates) {
        const tpls = localStorage.getItem('db_templates') || localStorage.getItem('notification_templates');
        try {
          const parsed = tpls ? JSON.parse(tpls) : [];
          dataToExport.templates = Array.isArray(parsed) ? parsed : [];
        } catch {
          dataToExport.templates = [];
        }
      }
      
      if (selLogs) {
        dataToExport.logs = await dbService.getNotificationLogs();
      }

      const dateStr = new Date().toISOString().split('T')[0];
      
      if (exportFormat === 'json') {
        const jsonString = JSON.stringify(dataToExport, null, 2);
        const blob = new Blob([jsonString], { type: 'application/json' });
        const fileName = `backup_${dateStr}.json`;
        const mimeType = 'application/json';

        setExportBlob({ blob, mime: mimeType, name: fileName });

        const result = saveFileToDeviceSync(
          blob,
          fileName,
          mimeType,
          { textContent: jsonString }
        );

        setIsExporting(false);

        if (result.success) {
          setExportResult(result);
          onSuccess();
        } else {
          setExportNotice(result.error || 'حدث خطأ أثناء محاولة حفظ الملف.');
        }
      } else {
        // Excel Export
        const wb = XLSX.utils.book_new();
        
        if (selSettings && dataToExport.settings) {
          const ws = XLSX.utils.json_to_sheet(Object.entries(dataToExport.settings).map(([k, v]) => ({ Key: k, Value: v })));
          XLSX.utils.book_append_sheet(wb, ws, "الاعدادات");
        }
        
        if (selCenterInfo && dataToExport.centerInfo) {
          const ws = XLSX.utils.json_to_sheet([dataToExport.centerInfo]);
          XLSX.utils.book_append_sheet(wb, ws, "معلومات المركز");
        }
        
        if (selContacts && dataToExport.contacts?.length) {
          const ws = XLSX.utils.json_to_sheet(dataToExport.contacts);
          XLSX.utils.book_append_sheet(wb, ws, "الاسماء");
        } else if (selContacts) {
          const ws = XLSX.utils.json_to_sheet([{ "الاسم": "لا توجد أسماء", "الهاتف": "" }]);
          XLSX.utils.book_append_sheet(wb, ws, "الاسماء");
        }
        
        if (selOrders && dataToExport.orders?.length) {
          const ws = XLSX.utils.json_to_sheet(dataToExport.orders);
          XLSX.utils.book_append_sheet(wb, ws, "العملاء");
        } else if (selOrders) {
          const ws = XLSX.utils.json_to_sheet([{ "رقم الطلب": "لا توجد طلبات", "العميل": "" }]);
          XLSX.utils.book_append_sheet(wb, ws, "العملاء");
        }
        
        if (selTemplates && dataToExport.templates?.length) {
          const ws = XLSX.utils.json_to_sheet(dataToExport.templates);
          XLSX.utils.book_append_sheet(wb, ws, "الرسائل");
        }
        
        if (selLogs && dataToExport.logs?.length) {
          const ws = XLSX.utils.json_to_sheet(dataToExport.logs);
          XLSX.utils.book_append_sheet(wb, ws, "الاشارات");
        }

        const { blob, dataUrl } = excelWorkbookToBlobAndDataUrl(wb);
        const fileName = `backup_${dateStr}.xlsx`;
        const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

        setExportBlob({ blob, mime: mimeType, name: fileName });

        const result = saveFileToDeviceSync(
          blob,
          fileName,
          mimeType,
          { dataUrl }
        );

        setIsExporting(false);

        if (result.success) {
          setExportResult(result);
          onSuccess();
        } else {
          setExportNotice(result.error || 'حدث خطأ أثناء محاولة حفظ الملف.');
        }
      }
    } catch (e: any) {
      console.error(e);
      setIsExporting(false);
      setExportNotice(e.message || 'حدث خطأ غير متوقع أثناء التصدير.');
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setExportNotice(null);

    const lowerName = file.name.toLowerCase();
    const isLikelyJson = lowerName.endsWith('.json') || file.type.includes('json');

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const content = evt.target?.result;
        if (!content) return;

        let importedData: any = {};

        if (isLikelyJson && typeof content === 'string') {
          importedData = JSON.parse(content);
        } else {
          const data = new Uint8Array(content as ArrayBuffer);
          // Also inspect UTF-8 text first in case a JSON backup was saved without a .json extension
          let parsedAsJson = false;
          try {
            const decoded = new TextDecoder('utf-8').decode(data).trim();
            if (decoded.startsWith('{') || decoded.startsWith('[')) {
              importedData = JSON.parse(decoded);
              parsedAsJson = true;
            }
          } catch {
            parsedAsJson = false;
          }

          if (!parsedAsJson) {
            const wb = XLSX.read(data, { type: 'array' });
            importedData = {};

            if (wb.SheetNames.includes('الاعدادات')) {
              const arr: any[] = XLSX.utils.sheet_to_json(wb.Sheets['الاعدادات']);
              importedData.settings = {};
              arr.forEach(row => { if (row.Key) importedData.settings[row.Key] = row.Value; });
            }
            if (wb.SheetNames.includes('معلومات المركز')) {
              const arr: any[] = XLSX.utils.sheet_to_json(wb.Sheets['معلومات المركز']);
              if (arr.length > 0) importedData.centerInfo = arr[0];
            }
            if (wb.SheetNames.includes('الاسماء')) {
              importedData.contacts = XLSX.utils.sheet_to_json(wb.Sheets['الاسماء']);
            }
            if (wb.SheetNames.includes('العملاء')) {
              importedData.orders = XLSX.utils.sheet_to_json(wb.Sheets['العملاء']);
            }
            if (wb.SheetNames.includes('الرسائل')) {
              importedData.templates = XLSX.utils.sheet_to_json(wb.Sheets['الرسائل']);
            }
            if (wb.SheetNames.includes('الاشارات')) {
              importedData.logs = XLSX.utils.sheet_to_json(wb.Sheets['الاشارات']);
            }
          }
        }
        
        // Apply imported data based on selections (protect auth/session & internal db keys)
        if (selSettings && importedData.settings && typeof importedData.settings === 'object') {
          Object.entries(importedData.settings).forEach(([k, v]) => {
            if (
              k &&
              !PROTECTED_SESSION_KEYS.has(k) &&
              !k.startsWith('db_') &&
              v !== undefined &&
              v !== null
            ) {
              localStorage.setItem(k, String(v));
            }
          });
        }

        if (selCenterInfo && importedData.centerInfo) {
          if (importedData.centerInfo.centerName) localStorage.setItem('centerName', String(importedData.centerInfo.centerName));
          if (importedData.centerInfo.centerMobile) localStorage.setItem('centerMobile', String(importedData.centerInfo.centerMobile));
        }

        const allOrders = await dbService.getOrders();
        let updatedOrders = [...allOrders];
        let ordersChanged = false;

        if (selContacts && Array.isArray(importedData.contacts)) {
          const newContacts = importedData.contacts
            .map((row: any, idx: number) => normalizeImportedOrderRow(row, idx, true))
            .filter((o: any): o is NonNullable<typeof o> => Boolean(o));
          updatedOrders = [...updatedOrders.filter(o => !isContactOrder(o)), ...newContacts];
          ordersChanged = true;
        }

        if (selOrders && Array.isArray(importedData.orders)) {
          const newOrders = importedData.orders
            .map((row: any, idx: number) => normalizeImportedOrderRow(row, idx, false))
            .filter((o: any): o is NonNullable<typeof o> => Boolean(o));
          updatedOrders = [...updatedOrders.filter(o => isContactOrder(o)), ...newOrders];
          ordersChanged = true;
        }

        if (ordersChanged) {
          LocalStorageDB.setCollection('orders', updatedOrders);
          if (updatedOrders.length > 0) {
            await dbService.saveOrdersBatch(updatedOrders);
          }
        }

        if (selTemplates && Array.isArray(importedData.templates)) {
          const tplsJson = JSON.stringify(importedData.templates);
          localStorage.setItem('db_templates', tplsJson);
          localStorage.setItem('notification_templates', tplsJson);
        }

        if (selLogs && Array.isArray(importedData.logs)) {
          const cleanLogs = importedData.logs
            .filter((l: any) => l && typeof l === 'object')
            .map((l: any, idx: number) => ({
              ...l,
              id: String(l.id || `LOG-${Date.now()}-${idx}`),
              orderId: String(l.orderId || 'unknown'),
              customerName: String(l.customerName || ''),
              customerPhone: String(l.customerPhone || ''),
              type: String(l.type || 'WhatsApp'),
              content: String(l.content || ''),
              status: String(l.status || 'sent'),
              timestamp: Number(l.timestamp) || Date.now() + idx,
            }));
          LocalStorageDB.setCollection('notification_logs', cleanLogs);
          for (let i = 0; i < cleanLogs.length; i += 25) {
            const chunk = cleanLogs.slice(i, i + 25);
            await Promise.all(chunk.map((l: any) => dbService.saveNotificationLog(l)));
          }
        }

        if (selSettings || selCenterInfo || selTemplates) {
          await dbService.saveAppSettingsBackup();
        }

        setExportNotice('تم الاستيراد بنجاح! جاري إعادة تحميل النظام...');
        setTimeout(() => window.location.reload(), 600);
        
      } catch (err) {
        console.error(err);
        setExportNotice('تعذر قراءة الملف المحدد. تأكد أنه ملف نسخة احتياطية صالح (JSON أو Excel).');
      }
    };
    
    if (isLikelyJson) {
      reader.readAsText(file);
    } else {
      reader.readAsArrayBuffer(file);
    }
    e.target.value = '';
  };

  const CheckboxRow = ({ label, checked, onChange }: { label: string, checked: boolean, onChange: (c: boolean) => void }) => (
    <div 
      className="flex items-center justify-between p-3 border border-gray-100 rounded-xl hover:bg-gray-50 cursor-pointer transition-colors"
      onClick={() => onChange(!checked)}
    >
      <span className="font-medium text-gray-700 text-sm">{label}</span>
      <div className={`w-5 h-5 rounded flex items-center justify-center transition-colors ${checked ? 'bg-teal-500 text-white' : 'bg-gray-200 text-transparent'}`}>
        <CheckSquare className="w-4 h-4" />
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[9999] flex items-start pt-1 sm:pt-2 overflow-y-auto justify-center p-2 bg-transparent" dir="rtl">
      <div className="bg-white rounded-3xl w-full max-w-md overflow-hidden animate-in slide-in-from-top-2 duration-150 shadow-2xl border border-gray-200 mb-4">
        <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50">
          <h3 className="font-bold text-gray-800 flex items-center gap-2">
            {exportResult 
              ? 'نتيجة تصدير النسخة الاحتياطية' 
              : mode === 'select' 
                ? 'النسخ الاحتياطي والاستعادة' 
                : (mode === 'export' ? 'تصدير البيانات' : 'استيراد البيانات')}
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition-colors p-1 rounded-lg hover:bg-gray-200">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6">
          {/* 1. SUCCESS EXPORT VIEW (same-interface unified saver) */}
          {exportResult ? (
            <BackupExportResultView
              result={exportResult}
              blobInfo={exportBlob}
              title="تم تجهيز وحفظ النسخة الاحتياطية بنجاح! 💾"
              onExportAgain={() => {
                setExportResult(null);
                setMode('export');
              }}
              onClose={onClose}
            />
          ) : mode === 'select' ? (
            /* 2. SELECT MODE VIEW */
            <div className="space-y-4">
              <button
                onClick={() => setMode('export')}
                className="w-full p-4 border-2 border-teal-100 bg-teal-50 hover:bg-teal-100 text-teal-800 rounded-2xl flex items-center gap-4 transition-colors"
              >
                <div className="p-3 bg-white rounded-xl shadow-sm"><Download className="w-6 h-6 text-teal-600" /></div>
                <div className="text-right">
                  <div className="font-bold text-lg">تصدير (Export)</div>
                  <div className="text-sm opacity-80 font-medium">حفظ بيانات النظام في ملف واختيار مكان الحفظ</div>
                </div>
              </button>
              
              <button
                onClick={() => setMode('import')}
                className="w-full p-4 border-2 border-indigo-100 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 rounded-2xl flex items-center gap-4 transition-colors"
              >
                <div className="p-3 bg-white rounded-xl shadow-sm"><Upload className="w-6 h-6 text-indigo-600" /></div>
                <div className="text-right">
                  <div className="font-bold text-lg">استيراد (Import)</div>
                  <div className="text-sm opacity-80 font-medium">استرجاع البيانات من ملف سابق</div>
                </div>
              </button>

              <div className={`p-3.5 rounded-2xl border text-right space-y-2 ${
                allFilesStatus?.granted ? 'bg-emerald-50 border-emerald-200' : 'bg-slate-50 border-slate-200'
              }`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-gray-800">
                    {allFilesStatus?.granted ? (
                      <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <HardDrive className="w-4 h-4 text-teal-600 shrink-0" />
                    )}
                    <span>صلاحية الوصول إلى جميع الملفات</span>
                  </div>
                  <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                    allFilesStatus?.granted ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                  }`}>
                    {allFilesStatus?.granted ? 'مفعّلة' : 'غير مفعّلة'}
                  </span>
                </div>
                {allFilesStatus?.message && (
                  <p className="text-[11px] text-gray-600 leading-relaxed">{allFilesStatus.message}</p>
                )}
                <button
                  type="button"
                  disabled={isRequestingFilesPerm}
                  onClick={async () => {
                    setIsRequestingFilesPerm(true);
                    try {
                      const res = await requestAllFilesAccessPermission();
                      setAllFilesStatus(res);
                    } finally {
                      setIsRequestingFilesPerm(false);
                    }
                  }}
                  className="w-full py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:opacity-60 text-white text-xs font-bold transition-colors flex items-center justify-center gap-1.5"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>{isRequestingFilesPerm ? 'جاري طلب الصلاحية...' : 'طلب صلاحية الوصول إلى الملفات'}</span>
                </button>
              </div>
            </div>
          ) : (
            /* 3. EXPORT / IMPORT CONFIG VIEW */
            <div className="space-y-4">
              <div className="text-sm text-gray-500 mb-2 font-medium">
                {mode === 'export' ? 'اختر البيانات التي تريد تصديرها:' : 'اختر البيانات التي تريد استيرادها من الملف:'}
              </div>
              
              <div className="space-y-2 max-h-[38vh] overflow-y-auto pl-2 pr-1 custom-scrollbar">
                <CheckboxRow label="الاعدادات (Settings)" checked={selSettings} onChange={setSelSettings} />
                <CheckboxRow label="معلومات مركز الصيانة" checked={selCenterInfo} onChange={setSelCenterInfo} />
                <CheckboxRow label="الاسماء (Contacts)" checked={selContacts} onChange={setSelContacts} />
                <CheckboxRow label="العملاء (Orders)" checked={selOrders} onChange={setSelOrders} />
                <CheckboxRow label="الرسائل (Templates)" checked={selTemplates} onChange={setSelTemplates} />
                <CheckboxRow label="الاشارات (Logs)" checked={selLogs} onChange={setSelLogs} />
              </div>
              
              <div className="flex gap-2 justify-end pt-1">
                <button onClick={() => toggleAll(true)} className="text-xs font-bold text-teal-600 hover:text-teal-800 cursor-pointer">تحديد الكل</button>
                <span className="text-gray-300">|</span>
                <button onClick={() => toggleAll(false)} className="text-xs font-bold text-gray-500 hover:text-gray-700 cursor-pointer">إلغاء التحديد</button>
              </div>

              {exportNotice && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>{exportNotice}</span>
                </div>
              )}

              {mode === 'export' && (
                <div className="pt-3 border-t border-gray-100">
                  <div className="text-sm text-gray-500 mb-2 font-medium">صيغة الملف:</div>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setExportFormat('json')}
                      className={`p-3 rounded-xl border flex items-center justify-center gap-2 font-bold transition-all cursor-pointer ${exportFormat === 'json' ? 'bg-teal-50 border-teal-200 text-teal-700 ring-2 ring-teal-500/20' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                    >
                      <FileJson className="w-5 h-5 text-teal-600" />
                      JSON
                    </button>
                    <button
                      type="button"
                      onClick={() => setExportFormat('excel')}
                      className={`p-3 rounded-xl border flex items-center justify-center gap-2 font-bold transition-all cursor-pointer ${exportFormat === 'excel' ? 'bg-emerald-50 border-emerald-200 text-emerald-700 ring-2 ring-emerald-500/20' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                    >
                      <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
                      Excel
                    </button>
                  </div>
                  <p className="text-[11px] text-gray-400 mt-2 text-right">
                    💡 سيتم حفظ وتنزيل ملف النسخة الاحتياطية مباشرة إلى ذاكرة جهازك (مجلد التنزيلات Downloads).
                  </p>
                </div>
              )}

              {mode === 'import' && (
                <div className="pt-2">
                  <div className="bg-amber-50 text-amber-800 text-[11px] p-3 rounded-xl flex items-start gap-2 mb-4 font-medium leading-relaxed">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>تنبيه: استيراد البيانات سيقوم بدمج أو استبدال البيانات الحالية للخيارات المحددة. يرجى أخذ نسخة احتياطية أولاً.</span>
                  </div>
                  <input
                    type="file"
                    className="hidden"
                    ref={fileInputRef}
                    onChange={handleImportFile}
                  />
                </div>
              )}

              <div className="flex gap-3 pt-4 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setMode('select')}
                  disabled={isExporting}
                  className="flex-1 py-3 bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold rounded-xl transition-colors text-xs"
                >
                  رجوع
                </button>
                {mode === 'export' ? (
                  <button
                    type="button"
                    onClick={handleExport}
                    disabled={isExporting}
                    className="flex-[2] py-3 bg-teal-600 hover:bg-teal-700 disabled:bg-teal-400 text-white font-bold rounded-xl transition-colors flex justify-center items-center gap-2 shadow-lg shadow-teal-500/30 text-xs"
                  >
                    {isExporting ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>جاري حفظ وتجهيز الملف...</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-4 h-4" />
                        <span>تصدير الآن</span>
                      </>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-[2] py-3 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl transition-colors flex justify-center items-center gap-2 shadow-lg shadow-indigo-500/30 text-xs"
                  >
                    <Upload className="w-4 h-4" />
                    <span>اختيار ملف للاستيراد</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
