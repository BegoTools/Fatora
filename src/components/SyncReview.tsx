import { useState } from 'react';
import type { SyncConflictSummary } from '@/services/saleReplay';
import type { Warehouse } from '@/services/warehouse';
import type { Strategy } from '@/db/syncLedger';
import { buildSyncRecoveryExport } from '@/db/fileStore';
import { saveFile } from '@/services/saveFile';
import { toast } from 'sonner';

const issues = {
  missing_base: ['نسخة الأساس غير متاحة. راجع النسختين يدويًا.', 'Missing baseline. Review both copies manually.'],
  different_content: ['نفس المعرّف بمحتوى مختلف. راجع المستندين.', 'Same ID with different contents. Review both documents.'],
  other_changes: ['توجد تعديلات إضافية لا يشملها دمج الفواتير.', 'Additional changes would be omitted by replay.'],
  stock: ['الرصيد لا يكفي للبيعتين. راجع التسليم الفعلي وسوِّ المخزون بمستند معتمد قبل إعادة الفحص.', 'Insufficient stock for both sales. Check delivery and record an authorized adjustment before rechecking.'],
  rejected: ['تعذّر مطابقة المستندات والقيود. راجع البنود قبل الدمج.', 'Could not reproduce the documents and postings. Review the entries.'],
  no_new_documents: ['لا توجد مستندات جديدة يمكن ترحيلها.', 'No new documents to replay.'],
};

function resolveWarehouseLabel(id: string, ar: boolean, warehouses?: Warehouse[]) {
  const match = (warehouses || []).find(w => w.id === id);
  if (match) return ar ? (match.nameAr || match.name) : (match.name || match.nameAr);
  if (id === 'wh-main') return ar ? 'المخزن الرئيسي' : 'Main warehouse';
  return id;
}

export function conflictMessage(summary: SyncConflictSummary | null, ar: boolean, warehouses?: Warehouse[]) {
  if (!summary) return ar ? 'تعارض مزامنة يحتاج مراجعة المدير' : 'Sync conflict requires administrator review';
  const warehouseIds = [...new Set(summary.documents.map(doc => doc.warehouse).filter((v): v is string => Boolean(v)))];
  const names = warehouseIds.map(id => resolveWarehouseLabel(id, ar, warehouses));
  return [
    ar ? `مستندات مختلفة (${summary.documents.length})` : `${summary.documents.length} differing document${summary.documents.length === 1 ? '' : 's'}`,
    ...names, summary.issue ? issues[summary.issue][ar ? 0 : 1] : ar ? 'تغييرات متزامنة على جهازين' : 'Concurrent changes on two devices',
  ].join(' · ');
}

export function RecoveryDownload({ ar }: { ar: boolean }) {
  const [format, setFormat] = useState<'record' | 'local' | 'cloud' | 'proof'>('record');
  const [downloading, setDownloading] = useState(false);

  const download = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const exported = await buildSyncRecoveryExport(format).catch(() => null);
      if (!exported) {
        toast.error(ar ? 'لا توجد نسخة متاحة لهذا الحساب على الجهاز.' : 'No copy available for this account on this device.');
        return;
      }
      const saved = await saveFile(
        new Blob([exported.content], { type: 'application/json' }),
        exported.fileName,
      );
      if (saved) {
        toast.success(
          ar
            ? `تم تنزيل ملف الاستعادة (${exported.fileName}).`
            : `Recovery file downloaded (${exported.fileName}).`,
        );
      }
    } catch {
      toast.error(ar ? 'تعذر تصدير ملف الاستعادة. حاول مجدداً.' : 'Could not export the recovery file. Please try again.');
    } finally {
      setDownloading(false);
    }
  };

  return <div className="flex flex-wrap items-center gap-2 text-xs">
    <select className="rounded-[10px] border border-input bg-surface-container-low px-2.5 py-2 text-foreground" value={format}
      aria-label={ar ? 'ملفات الرجوع' : 'Recovery files'} onChange={e => setFormat(e.target.value as 'record' | 'local' | 'cloud' | 'proof')}>
      <option value="record">{ar ? 'آخر نسخة رجوع وسجل القرارات' : 'Latest recovery copy and decisions'}</option>
      <option value="local">{ar ? 'نسخة هذا الجهاز' : 'This device snapshot'}</option>
      <option value="cloud">{ar ? 'النسخة السحابية' : 'Cloud snapshot'}</option>
      <option value="proof">{ar ? 'أدلة محجوبة تحتاج مراجعة' : 'Redacted evidence for review'}</option>
    </select>
    <button
      type="button"
      data-sync-download
      disabled={downloading}
      onClick={() => void download()}
      className="h-9 rounded-[10px] border border-primary/30 bg-primary/10 px-3 font-semibold text-primary hover:bg-primary/20 disabled:opacity-50 transition-colors"
    >
      {downloading ? (ar ? 'جارٍ التنزيل...' : 'Downloading...') : (ar ? 'تنزيل' : 'Download')}
    </button>
  </div>;
}

const sectionLabels: Record<string, string> = {
  items: 'الأصناف', treasuryAccounts: 'حسابات الخزينة', salesInvoices: 'فواتير البيع', returns: 'المرتجعات',
  exchanges: 'الاستبدال', transactions: 'الحركات المالية', journalEntries: 'القيود', customers: 'العملاء',
  stockCounts: 'الجرد', branches: 'الفروع', invoiceDesign: 'تصميم الفاتورة', company: 'الشركة', auditLogs: 'سجل المراجعة',
};

export function SyncReview({ ar, summary, busy, resolve, warehouses }: {
  ar: boolean; summary: SyncConflictSummary; busy: boolean;
  resolve: (strategy: Strategy, note: string) => void;
  warehouses?: Warehouse[];
}) {
  const [note, setNote] = useState('');
  const labels = ar ? ['الجهاز', 'السحابة', 'بعد الدمج'] : ['Device', 'Cloud', 'After merge'];
  const copies = [summary.local, summary.cloud, summary.merged];
  const quantities = copies.map(copy => new Map(copy?.stock.map(item => [item.id, item])));
  const affected = [...new Set(quantities.flatMap(rows => [...rows.keys()]))].filter(id =>
    quantities[0].get(id)?.quantity !== quantities[1].get(id)?.quantity ||
    (summary.merged && quantities[1].get(id)?.quantity !== quantities[2].get(id)?.quantity));
  const options = [
    ['merge_local_sales', Boolean(summary.merged), ar ? 'اعتماد الدمج' : 'Approve merge'],
    ['accept_cloud', summary.canAccept, ar ? 'اعتماد السحابة فقط' : 'Use cloud only'],
    ['keep_local', summary.canReplace, ar ? 'استبدال السحابة بنسخة الجهاز' : 'Replace cloud with device copy'],
  ] as const;
  const available = options.filter(option => option[1]);
  return <div className="space-y-3 text-sm">
    <p className="rounded-[10px] border border-amber-600/30 bg-amber-500/12 p-3 text-amber-900 dark:text-amber-200">{conflictMessage(summary, ar, warehouses)}</p>
    <p className="text-xs text-muted-foreground">{ar ? 'الأرصدة مؤقتة لحين المطابقة. إصدار السحابة' : 'Balances pending reconciliation. Cloud version'} {summary.version}</p>
    <table className="w-full text-xs text-center tabular-nums border border-border rounded-[10px] overflow-hidden">
      <thead className="bg-surface-container-low text-muted-foreground"><tr>{(ar ? ['النسخة', 'الخزائن', 'القيود', 'مدين', 'دائن'] :
        ['Copy', 'Treasury', 'Entries', 'Debit', 'Credit']).map(title => <th className="py-2 font-semibold" key={title}>{title}</th>)}</tr></thead>
      <tbody>{[summary.local, summary.cloud, summary.merged].map((row, i) => row && <tr key={i} className="border-t border-border">
        <th className="py-2">{labels[i]}</th>
        {[row.cash, row.journals, row.debit, row.credit].map((value, index) => <td key={index} dir="ltr">{value}</td>)}
      </tr>)}</tbody>
    </table>
    {affected.length > 0 && <div className="max-h-24 overflow-y-auto rounded-md bg-muted/50 p-2 text-xs">
      <p className="mb-1 font-semibold">{ar ? 'رصيد الصنف' : 'Stock by item'}</p>
      {affected.map(id => <div key={id} className="flex flex-wrap justify-between gap-2">
        <span>{(quantities[0].get(id) ?? quantities[1].get(id))?.name}</span>
        {copies.map((copy,i) => copy && <span key={i}>{labels[i]} <bdi>{quantities[i].get(id)?.quantity ?? '—'}</bdi></span>)}
      </div>)}
    </div>}
    <ul className="space-y-1 text-xs">{summary.documents.map(doc =>
      <li className="flex flex-wrap justify-between gap-1" key={doc.id}>
        <bdi>{doc.number}</bdi><bdi className="text-muted-foreground">{doc.id}</bdi>
        <span>{doc.side === 'both' ? (ar ? 'مختلف' : 'Different') : labels[doc.side === 'local' ? 0 : 1]}</span>
      </li>)}</ul>
    {summary.corrections.map(row => <p key={row.from}>{ar ? 'تغيير الرقم عند الدمج' : 'Renumber on merge'} <bdi dir="ltr">{row.from} → {row.to}</bdi></p>)}
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">{ar ? 'جميع الفروق' : 'All differences'} ({summary.differences.length})</summary>
      <p>{ar ? 'القيم بالترتيب من اليسار · الجهاز / السحابة' : 'Values from left to right · Device / Cloud'}</p>
      {summary.differences.map(row => <div key={row.section} className="mt-2 break-words">
        <strong>{ar ? sectionLabels[row.section] ?? row.section : row.section}</strong> <bdi>{row.ids.join(', ')}</bdi>
        {row.details.map((detail,index) => <p dir="ltr" key={index}>{detail}</p>)}
      </div>)}
    </details>
    {available.length > 0 && <>
      <p className="text-xs">{ar ? 'سنحفظ النسختين على هذا الجهاز قبل التنفيذ. اختيار نسخة واحدة يستبعد باقي التعديلات من البيانات النشطة.' :
        'Both copies will be archived on this device first. Choosing one copy excludes all other edits from active data.'}</p>
      <input className="w-full h-10 rounded-[10px] border border-input bg-surface-container-low px-3 text-foreground focus:bg-card" maxLength={500} disabled={busy}
        placeholder={ar ? 'سبب القرار (مطلوب)' : 'Reason for decision (required)'} value={note} onChange={e => setNote(e.target.value)} />
      {available.map(([strategy, , label]) => <button key={strategy} type="button" disabled={busy || !note.trim()}
        onClick={() => resolve(strategy, note)} data-sync-choice={strategy}
        className={'block w-full h-10 rounded-[10px] px-4 font-semibold disabled:opacity-50 transition-colors ' + (strategy === 'merge_local_sales' ? 'bg-primary text-primary-foreground hover:bg-primary-hover' : 'border border-border bg-card text-foreground hover:bg-surface-container-low')}>
        {label}
      </button>)}
    </>}
  </div>;
}
