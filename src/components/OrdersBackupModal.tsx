import React, { useState, useRef, useEffect } from 'react';
import {
  Download,
  Upload,
  FileSpreadsheet,
  FileJson,
  X,
  AlertTriangle,
  Check,
  Loader2,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { dbService, LocalStorageDB } from '../lib/firebase';
import { isContactOrder } from '../types';
import {
  saveFileToDeviceSync,
  excelWorkbookToBlobAndDataUrl,
  SaveFileResult,
} from '../utils/fileSaver';
import { repairGarbledContactName } from '../utils/vcfParser';
import { BackupExportResultView } from './BackupExportResultView';

interface OrdersBackupModalProps {
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
}

const OrderList = ({
  orders,
  onToggle,
  onToggleAll,
}: {
  orders: any[];
  onToggle: (id: string) => void;
  onToggleAll: (sel: boolean) => void;
}) => (
  <div className="space-y-2">
    <div className="flex justify-between items-center px-1 text-xs">
      <span className="text-gray-500 font-medium">عدد السجلات: {orders.length}</span>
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
      {orders.map((order) => (
        <div
          key={order.id}
          onClick={() => onToggle(order.id)}
          className="flex items-center justify-between p-2.5 hover:bg-gray-50 rounded-xl cursor-pointer transition-colors"
        >
          <div className="flex flex-col text-right">
            <span className="font-bold text-gray-800 text-xs">
              {order.customerName} - {order.brandModel}
            </span>
            <span className="text-[10px] text-gray-400 font-mono">
              {order.id} | {order.customerPhone}
            </span>
          </div>
          <div
            className={`w-5 h-5 rounded flex items-center justify-center transition-colors ${
              order.selected ? 'bg-teal-500 text-white' : 'bg-gray-200 text-transparent'
            }`}
          >
            <Check className="w-3.5 h-3.5 stroke-[3]" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

export const OrdersBackupModal: React.FC<OrdersBackupModalProps> = ({ onClose, onSuccess }) => {
  const [mode, setMode] = useState<'select' | 'export' | 'import' | 'import_preview'>('select');
  const [exportFormat, setExportFormat] = useState<'excel' | 'json'>('excel');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [exportOrders, setExportOrders] = useState<any[]>(() =>
    LocalStorageDB.getCollection('orders')
      .filter((o) => !isContactOrder(o))
      .map((o) => ({ ...o, selected: true }))
  );
  const [importOrders, setImportOrders] = useState<any[]>([]);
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
      loadExportOrders();
    }
  }, [mode]);

  const loadExportOrders = async () => {
    const allOrders = await dbService.getOrders();
    const actualOrders = allOrders
      .filter((o) => !isContactOrder(o))
      .map((o) => ({
        ...o,
        selected: true,
      }));
    setExportOrders(actualOrders);
  };

  const handleExport = () => {
    setExportNotice(null);
    setExportResult(null);

    const ordersToExport = exportOrders
      .filter((o) => o.selected)
      .map(({ selected, ...clean }) => clean);

    if (ordersToExport.length === 0) {
      setExportNotice('يرجى تحديد سجل واحد على الأقل للتصدير.');
      return;
    }

    try {
      const dateStr = new Date().toISOString().split('T')[0];

      if (exportFormat === 'json') {
        const jsonContent = JSON.stringify(ordersToExport, null, 2);
        const mimeType = 'application/json';
        const blob = new Blob([jsonContent], { type: mimeType });
        const fileName = `orders_${dateStr}.json`;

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
        const exportData = ordersToExport.map((o) => ({
          'رقم الطلب': o.id,
          'اسم العميل': repairGarbledContactName(o.customerName) || o.customerName || '',
          'رقم الهاتف': o.customerPhone,
          'نوع الجهاز': o.deviceType,
          'الماركة والموديل': o.brandModel,
          'الرقم التسلسلي': o.serialNumber || '',
          'وصف العطل': o.faultDescription,
          'التكلفة المتوقعة': o.estimatedCost || 0,
          'الكلف الإضافية': o.extraCost || 0,
          'سبب الكلفة الإضافية': o.extraCostReason || '',
          'الدفعة المقدمة': o.advancePayment || 0,
          'التكلفة الفعلية': o.actualCost !== undefined ? o.actualCost : '',
          'الحالة': o.status,
          'تاريخ التسليم المتوقع': o.expectedDeliveryDate,
          'اسم الفني': o.technician || '',
          'ملاحظات': o.notes || '',
          'تاريخ الإنشاء': o.createdAt ? new Date(o.createdAt).toLocaleString('ar-SA') : '',
        }));

        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.json_to_sheet(exportData);

        ws['!cols'] = [
          { wch: 15 },
          { wch: 20 },
          { wch: 15 },
          { wch: 15 },
          { wch: 20 },
          { wch: 15 },
          { wch: 25 },
          { wch: 15 },
          { wch: 15 },
          { wch: 20 },
          { wch: 15 },
          { wch: 15 },
          { wch: 15 },
          { wch: 15 },
          { wch: 15 },
          { wch: 25 },
          { wch: 20 },
        ];

        XLSX.utils.book_append_sheet(wb, ws, 'السجلات');

        const { blob, dataUrl } = excelWorkbookToBlobAndDataUrl(wb);
        const fileName = `orders_${dateStr}.xlsx`;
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
      setExportNotice(e.message || 'حدث خطأ أثناء تصدير السجلات.');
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
        let importedData: any[] = [];
        let parsedAsJson = false;

        try {
          const decoded = new TextDecoder('utf-8').decode(data).trim();
          if (decoded.startsWith('{') || decoded.startsWith('[')) {
            const parsed = JSON.parse(decoded);
            importedData = Array.isArray(parsed)
              ? parsed
              : Array.isArray(parsed.orders)
              ? parsed.orders
              : [];
            parsedAsJson = true;
          }
        } catch {
          parsedAsJson = false;
        }

        if (!parsedAsJson) {
          const wb = XLSX.read(data, { type: 'array' });
          const sheetName = wb.SheetNames.includes('السجلات') ? 'السجلات' : wb.SheetNames[0];
          importedData = XLSX.utils.sheet_to_json(wb.Sheets[sheetName]);
        }

        const baseTs = Date.now();
        const mappedOrders = importedData
          .filter((row: any) => row && typeof row === 'object' && String(row['رقم الطلب'] || '').trim() !== 'لا توجد طلبات')
          .map((row: any, idx: number) => ({
            id: String(row['رقم الطلب'] || row.id || `IMP-${baseTs}-${idx}-${Math.random().toString(36).slice(2, 6)}`).trim(),
            customerName: String(repairGarbledContactName(row['اسم العميل'] || row.customerName || '') || (row['اسم العميل'] || row.customerName || '')).trim(),
            customerPhone: String(row['رقم الهاتف'] || row.customerPhone || '').trim(),
            deviceType: String(row['نوع الجهاز'] || row.deviceType || 'أخرى'),
            brandModel: String(row['الماركة والموديل'] || row.brandModel || ''),
            serialNumber: String(row['الرقم التسلسلي'] || row.serialNumber || ''),
            faultDescription: String(row['وصف العطل'] || row.faultDescription || ''),
            estimatedCost: Number(row['التكلفة المتوقعة'] ?? row.estimatedCost) || 0,
            extraCost: Number(row['الكلف الإضافية'] ?? row.extraCost) || 0,
            extraCostReason: String(row['سبب الكلفة الإضافية'] || row.extraCostReason || ''),
            advancePayment: Number(row['الدفعة المقدمة'] ?? row.advancePayment) || 0,
            ...(row['التكلفة الفعلية'] !== '' && row['التكلفة الفعلية'] !== undefined
              ? { actualCost: Number(row['التكلفة الفعلية']) || 0 }
              : row.actualCost !== undefined
              ? { actualCost: Number(row.actualCost) || 0 }
              : {}),
            status: String(row['الحالة'] || row.status || 'received'),
            expectedDeliveryDate: String(
              row['تاريخ التسليم المتوقع'] || row.expectedDeliveryDate || ''
            ),
            technician: String(row['اسم الفني'] || row.technician || ''),
            notes: String(row['ملاحظات'] || row.notes || ''),
            createdAt: Number(row.createdAt) || baseTs + idx,
            updatedAt: Number(row.updatedAt) || baseTs + idx,
            statusHistory: Array.isArray(row.statusHistory) ? row.statusHistory : [],
            selected: true,
          }))
          .filter((o) => o.id && (o.customerName || o.customerPhone));

        if (mappedOrders.length === 0) {
          setImportNotice({
            type: 'error',
            text: 'لم يتم العثور على سجلات صالحة في الملف.',
          });
          return;
        }

        setImportOrders(mappedOrders);
        setMode('import_preview');
      } catch (err) {
        console.error(err);
        setImportNotice({
          type: 'error',
          text: 'تعذر قراءة الملف المحدد. تأكد أنه ملف سجلات صالح (Excel أو JSON).',
        });
      }
    };

    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const handleConfirmImport = async () => {
    if (isImporting) return;
    setImportNotice(null);
    const selectedToImport = importOrders.filter((o) => o.selected);
    if (selectedToImport.length === 0) {
      setImportNotice({ type: 'error', text: 'يرجى تحديد سجل واحد على الأقل للاستيراد.' });
      return;
    }

    setIsImporting(true);
    try {
      const allOrders = await dbService.getOrders();
      const existingById = new Map<string, any>(allOrders.map((o: any) => [o.id, o]));
      const cleanSelected = selectedToImport.map(({ selected, ...clean }) => {
        const existing = existingById.get(clean.id);
        return existing ? { ...existing, ...clean } : clean;
      });

      await dbService.saveOrdersBatch(cleanSelected);

      setImportNotice({
        type: 'ok',
        text: `تم استيراد وحفظ ${cleanSelected.length} سجل بنجاح ✓`,
      });
      await Promise.resolve(onSuccess());
    } catch (err) {
      console.error(err);
      setImportNotice({ type: 'error', text: 'حدث خطأ أثناء حفظ البيانات المستوردة.' });
    } finally {
      setIsImporting(false);
    }
  };

  const toggleExportOrder = (id: string) => {
    setExportOrders(
      exportOrders.map((o) => (o.id === id ? { ...o, selected: !o.selected } : o))
    );
  };

  const toggleImportOrder = (id: string) => {
    setImportOrders(
      importOrders.map((o) => (o.id === id ? { ...o, selected: !o.selected } : o))
    );
  };

  const getTitle = () => {
    if (exportResult) return 'تم تصدير سجلات الصيانة';
    if (mode === 'select') return 'تصدير / استيراد السجلات';
    if (mode === 'export') return 'تصدير السجلات';
    if (mode === 'import') return 'استيراد السجلات';
    if (mode === 'import_preview') return 'معاينة وتأكيد الاستيراد';
    return '';
  };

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
              title="تم تجهيز وحفظ ملف السجلات بنجاح! 💾"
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
                    حفظ سجلات الصيانة مباشرة من نفس الواجهة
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
                  <div className="text-sm opacity-80 font-medium">
                    استرجاع سجلات الصيانة من ملف Excel أو JSON
                  </div>
                </div>
              </button>
            </div>
          ) : mode === 'export' ? (
            <div className="space-y-4">
              <OrderList
                orders={exportOrders}
                onToggle={toggleExportOrder}
                onToggleAll={(sel) =>
                  setExportOrders(exportOrders.map((o) => ({ ...o, selected: sel })))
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
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => setExportFormat('excel')}
                    className={`flex-1 p-2.5 rounded-xl border flex items-center justify-center gap-2 font-bold transition-all text-xs cursor-pointer ${
                      exportFormat === 'excel'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 ring-2 ring-emerald-500/20'
                        : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    <FileSpreadsheet className="w-4 h-4" />
                    Excel (.xlsx)
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportFormat('json')}
                    className={`flex-1 p-2.5 rounded-xl border flex items-center justify-center gap-2 font-bold transition-all text-xs cursor-pointer ${
                      exportFormat === 'json'
                        ? 'border-teal-200 bg-teal-50 text-teal-700 ring-2 ring-teal-500/20'
                        : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    <FileJson className="w-4 h-4" />
                    JSON (.json)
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
                  <span>تصدير وحفظ المحدد ({exportOrders.filter((o) => o.selected).length})</span>
                </button>
              </div>
            </div>
          ) : mode === 'import' ? (
            <div className="space-y-4">
              <div className="bg-amber-50 text-amber-800 text-[11px] p-3 rounded-xl flex items-start gap-2 font-medium leading-relaxed">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  اختر ملف Excel أو JSON للبدء، سيتم عرض قائمة بالسجلات لتختار منها قبل الاستيراد النهائي.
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
              <OrderList
                orders={importOrders}
                onToggle={toggleImportOrder}
                onToggleAll={(sel) =>
                  setImportOrders(importOrders.map((o) => ({ ...o, selected: sel })))
                }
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
                      جاري الحفظ...
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      استيراد المحدد ({importOrders.filter((o) => o.selected).length})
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
