import type { CompanySettings, InvoiceDesign, InvoiceType, InvoiceSectionId } from '@/types';
import type { NormalizedInvoice } from './invoiceModel';
import { InvoiceSpreadsheetPreview } from './InvoiceSpreadsheetDesigner';
import { getInvoiceItemsPerPage, resolveInvoiceSpreadsheetTemplate } from './invoiceSpreadsheetTemplate';

interface InvoiceDocumentProps {
  invoice: NormalizedInvoice;
  company: CompanySettings;
  design: InvoiceDesign;
  type: InvoiceType;
  isRTL: boolean;
  editable?: boolean;
  selectedSection?: InvoiceSectionId;
  onSelectSection?: (section: InvoiceSectionId) => void;
  onSectionStyleChange?: (section: InvoiceSectionId, patch: { width?: number; height?: number; backgroundColor?: string; textColor?: string }) => void;
  onSectionMove?: (from: InvoiceSectionId, to: InvoiceSectionId) => void;
}

/** Preview of the approved Excel invoice template (شكل الفواتير.xlsx). */
export function InvoiceDocument({ invoice, company, design, isRTL }: InvoiceDocumentProps) {
  const sheet = resolveInvoiceSpreadsheetTemplate(design.spreadsheet);
  const itemsPerPage = getInvoiceItemsPerPage(sheet);
  const pageCount = itemsPerPage > 0 ? Math.max(1, Math.ceil(invoice.items.length / itemsPerPage)) : 1;

  return <div className="space-y-5">
    {Array.from({ length: pageCount }, (_, pageIndex) => (
      <div key={pageIndex} className="overflow-hidden rounded-lg bg-white shadow-sm">
        <InvoiceSpreadsheetPreview
          sheet={sheet}
          invoice={invoice}
          company={company}
          design={design}
          isRTL={isRTL}
          itemOffset={pageIndex * itemsPerPage}
          hideSummary={pageIndex < pageCount - 1}
        />
      </div>
    ))}
  </div>;
}
