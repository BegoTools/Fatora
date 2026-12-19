// Local, print-to-PDF report rendering. The browser/Tauri print dialog lets the
// user choose a physical printer or “Save as PDF” without sending any data away.
import { printDocument } from './printDocument';

export interface PrintableReport {
  title: string;
  subtitle?: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  direction?: 'rtl' | 'ltr';
}

const escapeHtml = (value: string | number): string => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function printReport(report: PrintableReport): void {
  const dir = report.direction ?? 'rtl';
  const emptyMessage = dir === 'rtl' ? 'لا توجد بيانات للفترة المحددة' : 'No data available for the selected period';
  const header = report.columns.map(column => `<th>${escapeHtml(column)}</th>`).join('');
  const body = report.rows.length
    ? report.rows.map(row => `<tr>${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${Math.max(1, report.columns.length)}">${emptyMessage}</td></tr>`;

  printDocument(`<!doctype html><html dir="${dir}"><head><meta charset="utf-8" />
    <title>${escapeHtml(report.title)}</title><style>
    body { font-family: "IBM Plex Sans Arabic", Arial, sans-serif; color: #172033; margin: 0; }
    .report-sheet { background: #ffffff; padding: 28px; border-radius: 8px; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
    h1 { margin: 0 0 4px; color: #00355f; font-size: 22px; }
    p { margin: 0 0 22px; color: #64748b; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th { background: #00355f; color: white; text-align: inherit; }
    th, td { padding: 9px; border: 1px solid #dbe3ee; }
    tr:nth-child(even) { background: #f8fafc; }
    th, td { overflow-wrap: anywhere; }
    ${report.columns.length > 9 ? 'table { font-size: 10px; } th, td { padding: 5px; }' : ''}
    @media print { .report-sheet { padding: 0; border-radius: 0; box-shadow: none; } }
    </style></head><body><div class="report-sheet"><h1>${escapeHtml(report.title)}</h1>
    ${report.subtitle ? `<p>${escapeHtml(report.subtitle)}</p>` : ''}
    <table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div></body></html>`, report.columns.length > 9 ? 'A4 landscape' : 'A4');
}
