import React, { useState, useRef, useEffect } from 'react';
import {
  Download,
  Upload,
  FileSpreadsheet,
  FileJson,
  X,
  AlertTriangle,
  FileText,
  Check,
  Loader2,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { dbService, LocalStorageDB } from '../lib/firebase';
import {
  saveFileToDeviceSync,
  excelWorkbookToBlobAndDataUrl,
  SaveFileResult,
} from '../utils/fileSaver';
import {
  decodeTextBuffer,
  extractContactFromRow,
  isUnclearContactName,
  parseVcfContacts,
  repairGarbledContactName,
} from '../utils/vcfParser';
import {
  normalizeCustomerNameKey,
  phonesMatch,
} from '../utils/customerBarcode';
import { BackupExportResultView } from './BackupExportResultView';

interface NamesBackupModalProps {
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
}

interface ContactEntry {
  name: string;
  phone: string;
  selected: boolean;
}

function mergeContactsList(customers: any[], orders: any[]): ContactEntry[] {
  const list: ContactEntry[] = [];

  const upsert = (rawName?: string, rawPhone?: string) => {
    const cleanName = repairGarbledContactName(rawName) || (rawName || '').trim();
    const cleanPhone = String(rawPhone || '').trim();
    if (!cleanName && !cleanPhone) return;

    const existing = list.find(
      (item) =>
        (cleanPhone && item.phone && phonesMatch(item.phone, cleanPhone)) ||
        (!cleanPhone &&
          !item.phone &&
          normalizeCustomerNameKey(item.name) === normalizeCustomerNameKey(cleanName))
    );

    if (existing) {
      if (
        isUnclearContactName(existing.name, existing.phone) &&
        !isUnclearContactName(cleanName, cleanPhone)
      ) {
        existing.name = cleanName;
      }
      if (!existing.phone && cleanPhone) {
        existing.phone = cleanPhone;
      }
    } else {
      list.push({
        name: cleanName || cleanPhone || 'بدون اسم',
        phone: cleanPhone,
        selected: true,
      });
    }
  };

  (customers || []).forEach((c: any) => upsert(c?.name, c?.phone));
  (orders || []).forEach((o: any) => upsert(o?.customerName, o?.customerPhone));

  return list;
}

function escapeVCardText(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, ' ')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .trim();
}

function buildInitialContacts(): ContactEntry[] {
  const allCustomers = LocalStorageDB.getCollection('customers');
  const allOrders = LocalStorageDB.getCollection('orders');
  return mergeContactsList(allCustomers, allOrders);
}

export const NamesBackupModal: React.FC<NamesBackupModalProps> = ({ onClose, onSuccess }) => {
  const [mode, setMode] = useState<'select' | 'export' | 'import' | 'import_preview'>('select');
  const [exportFormat, setExportFormat] = useState<'excel' | 'vcf' | 'json'>('excel');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [exportContacts, setExportContacts] = useState<ContactEntry[]>(() =>
    buildInitialContacts()
  );
  const [importContacts, setImportContacts] = useState<ContactEntry[]>([]);
  const [isImporting, setIsImporting] = useState(false);

  // Export & import states
  const [exportResult, setExportResult] = useState<SaveFileResult | null>(null);
  const [exportBlob, setExportBlob] = useState<{ blob: Blob; mime: string; name: string } | null>(
    null
  );
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<{ type: 'error' | 'ok'; text: string } | null>(
    null
  );

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  useEffect(() => {
    if (mode === 'export') {
      loadExportContacts();
    }
  }, [mode]);

  const loadExportContacts = async () => {
    const [allCustomers, allOrders] = await Promise.all([
      dbService.getCustomers(),
      dbService.getOrders(),
    ]);
    setExportContacts(mergeContactsList(allCustomers, allOrders));
  };

  const handleExport = () => {
    setExportNotice(null);
    setExportResult(null);

    const contactsToExport = exportContacts
      .filter((c) => c.selected)
      .map(({ name, phone }) => ({ name, phone }));

    if (contactsToExport.length === 0) {
      setExportNotice('يرجى تحديد جهة اتصال واحدة على الأقل للتصدير.');
      return;
    }

    try {
      const dateStr = new Date().toISOString().split('T')[0];

      if (exportFormat === 'vcf') {
        let vcfContent = '';
        contactsToExport.forEach((contact) => {
          const safeName = escapeVCardText(repairGarbledContactName(contact.name) || contact.name || 'بدون اسم');
          const safePhone = String(contact.phone || '').trim();
          vcfContent += `BEGIN:VCARD\r\nVERSION:3.0\r\nN:;${safeName};;;\r\nFN:${safeName}\r\n`;
          if (safePhone) {
            vcfContent += `TEL;TYPE=CELL:${safePhone}\r\n`;
          }
          vcfContent += `END:VCARD\r\n`;
        });

        const mimeType = 'text/vcard';
        const blob = new Blob(['\uFEFF' + vcfContent], { type: 'text/vcard;charset=utf-8' });
        const fileName = `contacts_${dateStr}.vcf`;

        setExportBlob({ blob, mime: mimeType, name: fileName });

        const result = saveFileToDeviceSync(blob, fileName, mimeType, {
          textContent: vcfContent,
        });

        if (result.success) {
          setExportResult(result);
        } else {
          setExportNotice(result.error || 'حدث خطأ أثناء حفظ الملف.');
        }
      } else if (exportFormat === 'json') {
        const jsonContent = JSON.stringify(contactsToExport, null, 2);
        const mimeType = 'application/json';
        const blob = new Blob([jsonContent], { type: mimeType });
        const fileName = `contacts_${dateStr}.json`;

        setExportBlob({ blob, mime: mimeType, name: fileName });

        const result = saveFileToDeviceSync(blob, fileName, mimeType, {
          textContent: jsonContent,
        });

        if (result.success) {
          setExportResult(result);
        } else {
          setExportNotice(result.error || 'حدث خطأ أثناء حفظ الملف.');
        }
      } else {
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.json_to_sheet(
          contactsToExport.map((c) => ({ الاسم: c.name, 'رقم الهاتف': c.phone }))
        );
        XLSX.utils.book_append_sheet(wb, ws, 'الاسماء');

        const { blob, dataUrl } = excelWorkbookToBlobAndDataUrl(wb);
        const fileName = `contacts_${dateStr}.xlsx`;
        const mimeType =
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

        setExportBlob({ blob, mime: mimeType, name: fileName });

        const result = saveFileToDeviceSync(blob, fileName, mimeType, { dataUrl });

        if (result.success) {
          setExportResult(result);
        } else {
          setExportNotice(result.error || 'حدث خطأ أثناء حفظ الملف.');
        }
      }
    } catch (e: any) {
      console.error(e);
      setExportNotice(e.message || 'حدث خطأ أثناء تصدير جهات الاتصال.');
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportNotice(null);

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const content = evt.target?.result;
        if (!content) return;

        const data = new Uint8Array(content as ArrayBuffer);
        const decodedText = decodeTextBuffer(data);
        const trimmedText = decodedText.trim();
        const importedContacts: any[] = [];
        let handled = false;

        // 1. JSON format (by content)
        if (trimmedText.startsWith('{') || trimmedText.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmedText);
            const list = Array.isArray(parsed)
              ? parsed
              : Array.isArray(parsed.contacts)
              ? parsed.contacts
              : [];
            list.forEach((r: any) => {
              const extracted = extractContactFromRow(r);
              const name = extracted.name || repairGarbledContactName(String(r.name || r.customerName || ''));
              const phone = extracted.phone || String(r.phone || r.customerPhone || '').trim();
              if (name || phone) {
                importedContacts.push({
                  name: name || phone,
                  phone,
                  selected: true,
                });
              }
            });
            handled = true;
          } catch {
            handled = false;
          }
        }

        // 2. VCF (vCard) format — full Android/iOS UTF-8, UTF-16, Windows-1256, Quoted-Printable & Base64 support
        if (!handled && /BEGIN:VCARD/i.test(decodedText)) {
          const parsedVcf = parseVcfContacts(data);
          parsedVcf.forEach((c) => {
            importedContacts.push({
              name: c.name,
              phone: c.phone,
              selected: true,
            });
          });
          handled = true;
        }

        // 3. Excel (.xlsx / .xls) or CSV fallback — decode CSV as UTF-8/Win-1256 text first so Arabic never garbles
        if (!handled) {
          const isZipBinary = data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b;
          const isOleBinary = data.length >= 4 && data[0] === 0xd0 && data[1] === 0xcf;
          const isCsvLike =
            file.name.toLowerCase().endsWith('.csv') ||
            file.name.toLowerCase().endsWith('.txt') ||
            (!isZipBinary && !isOleBinary);

          const wb = isCsvLike
            ? XLSX.read(decodedText, { type: 'string' })
            : XLSX.read(data, { type: 'array' });
          const sheetName = wb.SheetNames.includes('الاسماء') ? 'الاسماء' : wb.SheetNames[0];
          const rows: any[] = XLSX.utils.sheet_to_json(wb.Sheets[sheetName]);

          rows.forEach((r) => {
            const { name, phone } = extractContactFromRow(r);
            if (name || phone) {
              importedContacts.push({
                name: name || phone,
                phone,
                selected: true,
              });
            }
          });
        }

        if (importedContacts.length === 0) {
          setImportNotice({
            type: 'error',
            text: 'لم يتم العثور على جهات اتصال صالحة في الملف.',
          });
          return;
        }

        setImportContacts(importedContacts);
        setMode('import_preview');
      } catch (err) {
        console.error(err);
        setImportNotice({
          type: 'error',
          text: 'تعذر قراءة الملف المحدد. تأكد أنه ملف جهات اتصال صالح (VCF أو Excel أو JSON).',
        });
      }
    };

    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const handleConfirmImport = async () => {
    if (isImporting) return;
    setImportNotice(null);
    const selectedToImport = importContacts.filter((c) => c.selected);
    if (selectedToImport.length === 0) {
      setImportNotice({ type: 'error', text: 'يرجى تحديد جهة اتصال واحدة على الأقل للاستيراد.' });
      return;
    }

    setIsImporting(true);
    try {
      const [allOrders, allCustomers] = await Promise.all([
        dbService.getOrders(),
        dbService.getCustomers(),
      ]);

      const ordersToSave: any[] = [];
      const customersToUpdate: any[] = [];
      const seenBatchPhones: string[] = [];
      const seenBatchNames = new Set<string>();
      const baseTs = Date.now();
      let addedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;

      selectedToImport.forEach((contact, idx) => {
        const cleanName = repairGarbledContactName(contact.name) || contact.phone || 'بدون اسم';
        const cleanPhone = String(contact.phone || '').trim();
        const nameKey = normalizeCustomerNameKey(cleanName);

        // Deduplicate within the imported file itself
        if (cleanPhone && seenBatchPhones.some((p) => phonesMatch(p, cleanPhone))) {
          skippedCount++;
          return;
        }
        if (!cleanPhone && nameKey && seenBatchNames.has(nameKey)) {
          skippedCount++;
          return;
        }
        if (cleanPhone) seenBatchPhones.push(cleanPhone);
        if (nameKey) seenBatchNames.add(nameKey);

        // Check if this contact already exists in CustomerProfile or Orders
        const existingCustomer = (allCustomers || []).find(
          (c: any) =>
            (cleanPhone && c.phone && phonesMatch(c.phone, cleanPhone)) ||
            (!cleanPhone &&
              normalizeCustomerNameKey(repairGarbledContactName(c.name) || c.name) === nameKey)
        );
        const existingOrder = (allOrders || []).find(
          (o: any) =>
            (cleanPhone && o.customerPhone && phonesMatch(o.customerPhone, cleanPhone)) ||
            (!cleanPhone &&
              normalizeCustomerNameKey(repairGarbledContactName(o.customerName) || o.customerName) ===
                nameKey)
        );

        if (existingCustomer || existingOrder) {
          let updatedExisting = false;
          if (
            existingCustomer &&
            isUnclearContactName(existingCustomer.name, existingCustomer.phone) &&
            !isUnclearContactName(cleanName, cleanPhone)
          ) {
            customersToUpdate.push({
              ...existingCustomer,
              name: cleanName,
              updatedAt: Math.max(baseTs, Number(existingCustomer.updatedAt || 0) + 1),
            });
            updatedExisting = true;
          }
          if (
            existingOrder &&
            isUnclearContactName(existingOrder.customerName, existingOrder.customerPhone) &&
            !isUnclearContactName(cleanName, cleanPhone)
          ) {
            ordersToSave.push({
              ...existingOrder,
              customerName: cleanName,
              updatedAt: Math.max(baseTs, Number(existingOrder.updatedAt || 0) + 1),
            });
            updatedExisting = true;
          }
          if (updatedExisting) updatedCount++;
          else skippedCount++;
          return;
        }

        const uniqueSuffix = Math.random().toString(36).slice(2, 6);
        const dummyOrder: any = {
          id: `CON-${baseTs}-${idx}-${uniqueSuffix}`,
          customerName: cleanName,
          customerPhone: cleanPhone,
          deviceType: 'جهة اتصال',
          brandModel: 'مستورد من ملف',
          serialNumber: '',
          faultDescription: 'جهة اتصال مستوردة',
          estimatedCost: 0,
          status: 'received',
          expectedDeliveryDate: '',
          technician: '',
          notes: '',
          createdAt: baseTs + idx,
          updatedAt: baseTs + idx,
          statusHistory: [],
        };
        ordersToSave.push(dummyOrder);
        addedCount++;
      });

      if (customersToUpdate.length > 0) {
        await dbService.saveCustomersBatch(customersToUpdate);
      }
      if (ordersToSave.length > 0) {
        await dbService.saveOrdersBatch(ordersToSave);
      }

      const importedTotal = addedCount + updatedCount;
      const summaryParts: string[] = [];
      if (importedTotal > 0) summaryParts.push(`استيراد ${importedTotal} اسم`);
      if (skippedCount > 0) summaryParts.push(`تخطي ${skippedCount} مكرر`);

      setImportNotice({
        type: 'ok',
        text: `تم بنجاح: ${summaryParts.join('، ') || 'البيانات محدّثة مسبقاً'} ✓`,
      });

      await Promise.resolve(onSuccess());
    } catch (err) {
      console.error(err);
      setImportNotice({ type: 'error', text: 'حدث خطأ أثناء حفظ الأسماء.' });
    } finally {
      setIsImporting(false);
    }
  };

  const toggleExportContact = (idx: number) => {
    setExportContacts((prev) =>
      prev.map((c, i) => (i === idx ? { ...c, selected: !c.selected } : c))
    );
  };

  const toggleImportContact = (idx: number) => {
    setImportContacts((prev) =>
      prev.map((c, i) => (i === idx ? { ...c, selected: !c.selected } : c))
    );
  };

  const getTitle = () => {
    if (exportResult) return 'تم تصدير الأسماء';
    if (mode === 'select') return 'تصدير / استيراد الأسماء';
    if (mode === 'export') return 'تصدير الأسماء';
    if (mode === 'import') return 'استيراد الأسماء';
    if (mode === 'import_preview') return 'معاينة وتأكيد الاستيراد';
    return '';
  };

  const ContactList = ({
    contacts,
    onToggle,
    onToggleAll,
    isImport = false,
  }: {
    contacts: any[];
    onToggle: (key: any) => void;
    onToggleAll: (sel: boolean) => void;
    isImport?: boolean;
  }) => (
    <div className="space-y-2">
      <div className="flex justify-between items-center px-1 text-xs">
        <span className="text-gray-500 font-medium">عدد الأسماء: {contacts.length}</span>
        <div className="flex gap-2">
          <button
            onClick={() => onToggleAll(true)}
            className="text-teal-600 font-bold hover:underline"
          >
            تحديد الكل
          </button>
          <span className="text-gray-300">|</span>
          <button
            onClick={() => onToggleAll(false)}
            className="text-gray-500 font-bold hover:underline"
          >
            إلغاء الكل
          </button>
        </div>
      </div>

      <div className="border border-gray-100 rounded-2xl max-h-[40vh] overflow-y-auto divide-y divide-gray-50 custom-scrollbar p-1">
        {contacts.map((contact, idx) => (
          <div
            key={`${isImport ? 'imp' : 'exp'}-${idx}-${contact.phone}`}
            onClick={() => onToggle(idx)}
            className="flex items-center justify-between p-2.5 hover:bg-gray-50 rounded-xl cursor-pointer transition-colors"
          >
            <div className="flex flex-col text-right">
              <span className="font-bold text-gray-800 text-xs">{contact.name}</span>
              <span className="text-[10px] text-gray-400 font-mono">{contact.phone || 'بدون رقم'}</span>
            </div>
            <div
              className={`w-5 h-5 rounded flex items-center justify-center transition-colors ${
                contact.selected ? 'bg-teal-500 text-white' : 'bg-gray-200 text-transparent'
              }`}
            >
              <Check className="w-3.5 h-3.5 stroke-[3]" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-start pt-1 sm:pt-2 overflow-y-auto justify-center p-2 bg-transparent"
      dir="rtl"
    >
      <div className="bg-white rounded-3xl w-full max-w-md overflow-hidden animate-in slide-in-from-top-2 duration-150 shadow-2xl border border-gray-200 mb-4">
        <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50">
          <h3 className="font-bold text-gray-800 flex items-center gap-2">{getTitle()}</h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 transition-colors p-1 rounded-lg hover:bg-gray-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6">
          {exportResult ? (
            <BackupExportResultView
              result={exportResult}
              blobInfo={exportBlob}
              title="تم تجهيز وحفظ ملف الأسماء بنجاح! 💾"
              onExportAgain={() => {
                setExportResult(null);
                setMode('export');
              }}
              onClose={onClose}
            />
          ) : mode === 'select' ? (
            <div className="space-y-4">
              <button
                onClick={() => setMode('export')}
                className="w-full p-4 border-2 border-teal-100 bg-teal-50 hover:bg-teal-100 text-teal-800 rounded-2xl flex items-center gap-4 transition-colors"
              >
                <div className="p-3 bg-white rounded-xl shadow-sm">
                  <Download className="w-6 h-6 text-teal-600" />
                </div>
                <div className="text-right">
                  <div className="font-bold text-lg">تصدير (Export)</div>
                  <div className="text-sm opacity-80 font-medium">
                    حفظ الأسماء مباشرة من نفس الواجهة
                  </div>
                </div>
              </button>

              <button
                onClick={() => setMode('import')}
                className="w-full p-4 border-2 border-indigo-100 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 rounded-2xl flex items-center gap-4 transition-colors"
              >
                <div className="p-3 bg-white rounded-xl shadow-sm">
                  <Upload className="w-6 h-6 text-indigo-600" />
                </div>
                <div className="text-right">
                  <div className="font-bold text-lg">استيراد (Import)</div>
                  <div className="text-sm opacity-80 font-medium">استرجاع الأسماء من ملف</div>
                </div>
              </button>
            </div>
          ) : mode === 'export' ? (
            <div className="space-y-4">
              <ContactList
                contacts={exportContacts}
                onToggle={toggleExportContact}
                onToggleAll={(sel) =>
                  setExportContacts(exportContacts.map((c) => ({ ...c, selected: sel })))
                }
              />

              {exportNotice && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>{exportNotice}</span>
                </div>
              )}

              <div className="pt-2 border-t border-gray-100">
                <div className="text-xs text-gray-500 mb-2 font-medium">صيغة الملف:</div>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setExportFormat('excel')}
                    className={`p-2.5 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition-all text-xs cursor-pointer ${
                      exportFormat === 'excel'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700 ring-2 ring-emerald-500/20'
                        : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    <FileSpreadsheet className="w-4 h-4" />
                    Excel
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportFormat('vcf')}
                    className={`p-2.5 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition-all text-xs cursor-pointer ${
                      exportFormat === 'vcf'
                        ? 'bg-teal-50 border-teal-200 text-teal-700 ring-2 ring-teal-500/20'
                        : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    <FileText className="w-4 h-4" />
                    VCF
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportFormat('json')}
                    className={`p-2.5 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition-all text-xs cursor-pointer ${
                      exportFormat === 'json'
                        ? 'bg-indigo-50 border-indigo-200 text-indigo-700 ring-2 ring-indigo-500/20'
                        : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    <FileJson className="w-4 h-4" />
                    JSON
                  </button>
                </div>
              </div>

              <div className="flex gap-3 pt-3 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setMode('select')}
                  className="flex-1 py-3 bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold rounded-xl transition-colors text-xs"
                >
                  رجوع
                </button>
                <button
                  type="button"
                  onClick={handleExport}
                  className="flex-[2] py-3 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-xl transition-colors flex justify-center items-center gap-2 shadow-lg shadow-teal-500/30 text-xs"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    تصدير وحفظ المحدد ({exportContacts.filter((c) => c.selected).length})
                  </span>
                </button>
              </div>
            </div>
          ) : mode === 'import' ? (
            <div className="space-y-4">
              <div className="bg-amber-50 text-amber-800 text-[11px] p-3 rounded-xl flex items-start gap-2 font-medium leading-relaxed">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  اختر ملف Excel أو VCF أو JSON للبدء، سيتم عرض قائمة بالأسماء لتختار منها قبل الاستيراد النهائي.
                </span>
              </div>
              {importNotice && (
                <div
                  className={`p-3 rounded-xl border text-xs font-bold ${
                    importNotice.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-800'
                  }`}
                >
                  {importNotice.text}
                </div>
              )}
              <input
                type="file"
                className="hidden"
                ref={fileInputRef}
                onChange={handleImportFile}
              />

              <div className="flex gap-3 pt-4">
                <button
                  onClick={() => setMode('select')}
                  className="flex-1 py-3 bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold rounded-xl transition-colors text-xs"
                >
                  رجوع
                </button>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="flex-[2] py-3 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl transition-colors flex justify-center items-center gap-2 shadow-lg shadow-indigo-500/30 text-xs"
                >
                  <Upload className="w-4 h-4" />
                  اختيار ملف
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <ContactList
                contacts={importContacts}
                onToggle={toggleImportContact}
                onToggleAll={(sel) =>
                  setImportContacts(importContacts.map((c) => ({ ...c, selected: sel })))
                }
                isImport={true}
              />

              {importNotice && (
                <div
                  className={`p-3 rounded-xl border text-xs font-bold ${
                    importNotice.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-800'
                  }`}
                >
                  {importNotice.text}
                </div>
              )}

              <div className="flex gap-3 pt-4 border-t border-gray-100">
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => setMode('import')}
                  className="flex-1 py-3 bg-gray-100 hover:bg-gray-200 disabled:opacity-50 text-gray-700 font-bold rounded-xl transition-colors text-xs"
                >
                  رجوع
                </button>
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={handleConfirmImport}
                  className="flex-[2] py-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-bold rounded-xl transition-colors flex justify-center items-center gap-2 shadow-lg shadow-indigo-500/30 text-xs"
                >
                  {isImporting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      جاري حفظ الأسماء...
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      استيراد المحدد ({importContacts.filter((c) => c.selected).length})
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
