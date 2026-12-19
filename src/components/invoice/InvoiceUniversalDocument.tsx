// ============================================================
// Fatora ERP - عارض الفاتورة الموحدة A4 (Universal A4 Preview)
// ------------------------------------------------------------
// يطابق التصميم المرجعي (794px A4) باللغتين العربية والإنجليزية
// ويبقى على ورقة بيضاء حتى في الوضع الداكن، ويدعم التخصيص الكامل
// للمصمم بالنقر (الأقسام، الحقول، أعمدة الجدول، العناصر المخصّصة،
// الصور والأختام وقواعد العرض) مع تطابق تام مع الطباعة وPDF.
// ============================================================

import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Store } from 'lucide-react';
import fatoraLogoUrl from '@/assets/logo.png';
import type {
  CompanySettings,
  InvoiceDesign,
  InvoiceSectionId,
  InvoiceType,
  UniversalBlockZone,
  UniversalFieldId,
} from '@/types';
import { formatMoney, type NormalizedInvoice } from './invoiceModel';
import { A4_WIDTH_PX } from './invoicePagination';
import { matchesDisplayRule } from './invoiceDesignSchema';
import {
  buildInvoiceViewModel,
  resolveItemColumnCell,
  type InvoiceBannerVM,
  type ResolvedCustomBlockVM,
  type SummaryRowVM,
} from './invoiceViewLines';

export type DesignerSelection =
  | { kind: 'page' }
  | { kind: 'section'; sectionId: InvoiceSectionId }
  | { kind: 'field'; fieldId: UniversalFieldId }
  | { kind: 'column'; columnId: string }
  | { kind: 'block'; blockId: string };

interface InvoiceUniversalDocumentProps {
  invoice: NormalizedInvoice;
  company: CompanySettings;
  design: InvoiceDesign;
  type: InvoiceType;
  isRTL: boolean;
  watermarkText?: string;
  interactive?: boolean;
  selectedTarget?: DesignerSelection | null;
  onSelectTarget?: (target: DesignerSelection) => void;
}

function bannerColors(kind: InvoiceBannerVM['kind']): { bg: string; border: string; title: string; detail: string } {
  if (kind === 'reversed') {
    return { bg: '#FFDAD6', border: '#BA1A1A', title: '#93000A', detail: '#690005' };
  }
  if (kind === 'draft') {
    return { bg: '#FEF3C7', border: '#D97706', title: '#92400E', detail: '#78350F' };
  }
  if (kind === 'statement') {
    return { bg: '#E8F0FE', border: '#00377D', title: '#00377D', detail: '#1E3A5F' };
  }
  return { bg: '#F3F3FB', border: '#737783', title: '#191B21', detail: '#434752' };
}

function summaryToneColor(tone?: SummaryRowVM['tone'], fallback = '#191B21', muted = '#434752'): string {
  if (tone === 'success') return '#006C47';
  if (tone === 'primary') return '#00377D';
  if (tone === 'danger') return '#BA1A1A';
  if (tone === 'muted') return muted;
  return fallback;
}

function sameSelection(a: DesignerSelection | null | undefined, b: DesignerSelection): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === 'page' && b.kind === 'page') return true;
  if (a.kind === 'section' && b.kind === 'section') return a.sectionId === b.sectionId;
  if (a.kind === 'field' && b.kind === 'field') return a.fieldId === b.fieldId;
  if (a.kind === 'column' && b.kind === 'column') return a.columnId === b.columnId;
  if (a.kind === 'block' && b.kind === 'block') return a.blockId === b.blockId;
  return false;
}

function textAlignCss(align?: 'start' | 'center' | 'end'): CSSProperties['textAlign'] {
  if (align === 'center') return 'center';
  if (align === 'end') return 'end';
  return 'start';
}

function justifyCss(align?: 'start' | 'center' | 'end'): CSSProperties['justifyContent'] {
  if (align === 'center') return 'center';
  if (align === 'end') return 'flex-end';
  return 'flex-start';
}

function alignItemsCss(v?: 'top' | 'middle' | 'bottom'): CSSProperties['alignItems'] {
  if (v === 'middle') return 'center';
  if (v === 'bottom') return 'flex-end';
  return 'flex-start';
}

export function InvoiceUniversalDocument({
  invoice,
  company,
  design,
  type,
  isRTL,
  watermarkText,
  interactive = false,
  selectedTarget = null,
  onSelectTarget,
}: InvoiceUniversalDocumentProps) {
  const vm = buildInvoiceViewModel(invoice, company, design, type, isRTL, { watermarkText });
  const u = vm.universal;
  const cellDividerClass = isRTL ? 'border-l' : 'border-r';

  const selectProps = (target: DesignerSelection, testId?: string) => {
    if (!interactive || !onSelectTarget) {
      return testId ? { 'data-testid': testId } : {};
    }
    const isSelected = sameSelection(selectedTarget, target);
    return {
      'data-testid': testId,
      'data-designer-target': target.kind,
      'data-designer-selected': isSelected ? 'true' : 'false',
      role: 'button' as const,
      tabIndex: 0,
      onClick: (event: MouseEvent) => {
        event.stopPropagation();
        onSelectTarget(target);
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          onSelectTarget(target);
        }
      },
      style: {
        outline: isSelected ? '2px solid #00377D' : undefined,
        outlineOffset: isSelected ? '2px' : undefined,
        cursor: 'pointer',
      } as CSSProperties,
    };
  };

  const interactiveClass = (target: DesignerSelection) => {
    if (!interactive) return '';
    return sameSelection(selectedTarget, target)
      ? 'ring-2 ring-[#00377D] ring-offset-1 rounded-[4px] bg-[#00377D]/[0.03]'
      : 'hover:ring-1 hover:ring-[#00377D]/50 hover:rounded-[4px] transition-shadow';
  };

  const renderCustomBlocks = (
    zone: UniversalBlockZone,
    pageInfo: { isFirstPage: boolean; isLastPage: boolean },
  ): ReactNode => {
    const list = vm.customBlocksByZone[zone].filter(blk =>
      matchesDisplayRule(blk.rules, type, isRTL, pageInfo),
    );
    if (list.length === 0) return null;

    return (
      <div className="grid grid-cols-12 gap-2.5" data-testid={`invoice-zone-${zone}`}>
        {list.map((blk: ResolvedCustomBlockVM) => {
          const target: DesignerSelection = { kind: 'block', blockId: blk.id };
          const st = blk.style || {};
          const borderWidth = st.borderWidth ?? (blk.kind === 'notice' ? 1 : 0);
          const borderStyle = st.borderStyle || (borderWidth > 0 ? 'solid' : 'none');
          const boxStyle: CSSProperties = {
            textAlign: textAlignCss(st.align),
            fontFamily: st.fontFamily || u.typography.bodyFont,
            fontSize: `${st.fontSize || 12}px`,
            fontWeight: st.fontWeight || 400,
            color: st.color || u.colors.textColor,
            backgroundColor: st.backgroundColor || (blk.kind === 'notice' ? '#F3F3FB' : 'transparent'),
            border: borderStyle !== 'none' && borderWidth > 0
              ? `${borderWidth}px ${borderStyle} ${st.borderColor || u.colors.borderColor}`
              : undefined,
            padding: st.paddingPx !== undefined ? `${st.paddingPx}px` : (blk.kind === 'notice' ? '8px 10px' : '2px 0'),
            marginTop: st.marginTopPx ? `${st.marginTopPx}px` : undefined,
            borderRadius: borderWidth > 0 ? '6px' : undefined,
          };

          const colSpanClass = blk.width === 'half' && zone !== 'side_column' ? 'col-span-6' : 'col-span-12';
          const sp = selectProps(target, `invoice-block-${blk.id}`);

          return (
            <div
              key={blk.id}
              {...sp}
              className={`${colSpanClass} min-w-0 ${interactiveClass(target)}`}
              style={{ ...boxStyle, ...(sp.style || {}) }}
            >
              {blk.kind === 'divider' && (
                <hr
                  style={{
                    border: 0,
                    borderTop: `${Math.max(1, st.borderWidth || 1)}px ${st.borderStyle && st.borderStyle !== 'none' ? st.borderStyle : 'solid'} ${st.borderColor || u.colors.borderColor}`,
                  }}
                />
              )}

              {blk.kind === 'text' && (
                <p className="whitespace-pre-wrap break-words leading-relaxed">{blk.text || blk.label}</p>
              )}

              {blk.kind === 'notice' && (
                <div className="flex flex-col gap-0.5">
                  {blk.label && <p className="font-semibold text-[12px]">{blk.label}</p>}
                  <p className="whitespace-pre-wrap break-words text-[11.5px] leading-relaxed">{blk.text}</p>
                </div>
              )}

              {blk.kind === 'field' && (
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span style={{ color: u.colors.mutedColor }}>{blk.label}:</span>
                  <span className="font-semibold break-words">{blk.text || '—'}</span>
                </div>
              )}

              {blk.kind === 'image' && (
                <div
                  className="flex flex-col gap-1"
                  style={{
                    alignItems: st.align === 'center' ? 'center' : st.align === 'end' ? 'flex-end' : 'flex-start',
                  }}
                >
                  {blk.imageData ? (
                    <img
                      src={blk.imageData}
                      alt={blk.imageAlt || blk.label}
                      style={{
                        width: `${blk.imageWidthPx}px`,
                        height: `${blk.imageHeightPx}px`,
                        objectFit: 'contain',
                      }}
                    />
                  ) : (
                    <div
                      className="rounded border border-dashed border-[#737783] bg-[#F3F3FB] flex items-center justify-center text-[11px] text-[#434752] px-2 text-center"
                      style={{ width: `${blk.imageWidthPx}px`, height: `${blk.imageHeightPx}px` }}
                    >
                      {blk.label}
                    </div>
                  )}
                  {blk.label && blk.imageData && (
                    <span className="text-[10.5px]" style={{ color: u.colors.mutedColor }}>
                      {blk.label}
                    </span>
                  )}
                </div>
              )}

              {blk.kind === 'static_qr' && (
                <div
                  className="flex items-center gap-2.5"
                  style={{
                    justifyContent: justifyCss(st.align),
                    alignItems: alignItemsCss(st.verticalAlign || 'middle'),
                  }}
                >
                  {blk.qrImageData ? (
                    <img
                      src={blk.qrImageData}
                      alt={blk.label}
                      className="rounded border border-[#737783] bg-white p-1"
                      style={{
                        width: `${blk.imageWidthPx}px`,
                        height: `${blk.imageHeightPx}px`,
                        objectFit: 'contain',
                        imageRendering: 'pixelated',
                      }}
                    />
                  ) : (
                    <div
                      className="rounded border border-dashed border-[#737783] bg-white flex items-center justify-center text-[10px] text-[#434752]"
                      style={{ width: `${blk.imageWidthPx}px`, height: `${blk.imageHeightPx}px` }}
                    >
                      QR
                    </div>
                  )}
                  {blk.label && (
                    <div className="flex flex-col text-[11px] min-w-0">
                      <span className="font-semibold">{blk.label}</span>
                      {blk.qrValue && (
                        <span className="text-[10px] truncate max-w-[180px]" style={{ color: u.colors.mutedColor }}>
                          <bdi dir="ltr">{blk.qrValue}</bdi>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div
      dir={vm.dir}
      data-testid="universal-invoice-document"
      data-invoice-mode={invoice.mode}
      data-invoice-pages={vm.pagination.totalPages}
      className="flex flex-col items-center gap-6"
      style={{
        fontFamily: u.typography.bodyFont,
        fontSize: `${u.typography.baseFontSize}px`,
      }}
    >
      {vm.pagination.pages.map(page => {
        const pageInfo = { isFirstPage: page.isFirstPage, isLastPage: page.isLastPage };

        const sectionStyle = (secId: InvoiceSectionId): CSSProperties => {
          const cfg = u.sections[secId];
          return {
            backgroundColor: cfg?.backgroundColor || undefined,
            color: cfg?.textColor || undefined,
            borderColor: cfg?.borderColor || undefined,
            padding: cfg?.paddingPx ? `${cfg.paddingPx}px` : undefined,
            textAlign: cfg?.align ? textAlignCss(cfg.align) : undefined,
            borderRadius: cfg?.backgroundColor || cfg?.paddingPx ? '6px' : undefined,
          };
        };

        const renderHeaderSection = () => {
          if (!u.sections.header.visible) return null;
          const secTarget: DesignerSelection = { kind: 'section', sectionId: 'header' };
          const secSelect = selectProps(secTarget, 'invoice-section-header');

          return (
            <div key="header" className="flex flex-col gap-3">
              {page.isFirstPage ? (
                <header
                  {...secSelect}
                  className={`flex items-start justify-between gap-4 pb-4 border-b-2 border-[#191B21] ${interactiveClass(secTarget)}`}
                  style={{ ...sectionStyle('header'), ...(secSelect.style || {}) }}
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    {vm.fieldVisible.storeLogo && (
                      <div
                        {...selectProps({ kind: 'field', fieldId: 'storeLogo' }, 'invoice-field-storeLogo')}
                        className={`rounded-[8px] border border-[#737783] flex items-center justify-center shrink-0 overflow-hidden ${interactiveClass({ kind: 'field', fieldId: 'storeLogo' })}`}
                        style={{
                          width: `${u.page.logoSizePx}px`,
                          height: `${u.page.logoSizePx}px`,
                          backgroundColor: '#F3F3FB',
                          color: vm.accentColor,
                        }}
                      >
                        {vm.company.logo ? (
                          <img
                            src={vm.company.logo}
                            alt={vm.company.name}
                            className="w-full h-full object-contain p-0.5"
                          />
                        ) : (
                          <Store className="w-7 h-7" aria-hidden="true" />
                        )}
                      </div>
                    )}
                    <div className="flex flex-col gap-1 min-w-0">
                      {vm.fieldVisible.storeName && (
                        <h1
                          {...selectProps({ kind: 'field', fieldId: 'storeName' }, 'invoice-field-storeName')}
                          className={`text-[18px] leading-[26px] font-bold break-words ${interactiveClass({ kind: 'field', fieldId: 'storeName' })}`}
                          style={{ fontFamily: u.typography.headingFont, color: u.colors.textColor }}
                        >
                          {vm.company.name}
                        </h1>
                      )}
                      {vm.company.addressPhoneLine && (
                        <p
                          {...selectProps({ kind: 'field', fieldId: 'storeAddressPhone' }, 'invoice-field-storeAddressPhone')}
                          className={`text-[12px] leading-[18px] break-words ${interactiveClass({ kind: 'field', fieldId: 'storeAddressPhone' })}`}
                          style={{ color: u.colors.mutedColor }}
                        >
                          {vm.company.addressPhoneLine}
                        </p>
                      )}
                      {(vm.company.crValue || vm.company.taxValue) && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] leading-[18px]" style={{ color: u.colors.textColor }}>
                          {vm.company.crValue && (
                            <span
                              {...selectProps({ kind: 'field', fieldId: 'storeCr' }, 'invoice-field-storeCr')}
                              className={interactiveClass({ kind: 'field', fieldId: 'storeCr' })}
                            >
                              {vm.company.crLabel}{' '}
                              <strong
                                className="text-[13px] font-semibold tabular-nums"
                                style={{ fontFamily: u.typography.monoFont }}
                              >
                                <bdi dir="ltr">{vm.company.crValue}</bdi>
                              </strong>
                            </span>
                          )}
                          {vm.company.taxValue && (
                            <span
                              {...selectProps({ kind: 'field', fieldId: 'storeTaxId' }, 'invoice-field-storeTaxId')}
                              className={interactiveClass({ kind: 'field', fieldId: 'storeTaxId' })}
                            >
                              {vm.company.taxLabel}{' '}
                              <strong
                                className="text-[13px] font-semibold tabular-nums"
                                style={{ fontFamily: u.typography.monoFont }}
                              >
                                <bdi dir="ltr">{vm.company.taxValue}</bdi>
                              </strong>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-start gap-3 shrink-0">
                    <div className="flex flex-col items-end gap-1">
                      {vm.fieldVisible.docBadge && (
                        <span
                          {...selectProps({ kind: 'field', fieldId: 'docBadge' }, 'invoice-field-docBadge')}
                          className={`px-4 py-1 rounded-[6px] border text-[15px] leading-[22px] font-bold whitespace-nowrap ${interactiveClass({ kind: 'field', fieldId: 'docBadge' })}`}
                          style={{
                            backgroundColor: vm.accentColor,
                            borderColor: vm.accentColor,
                            color: '#FFFFFF',
                            fontFamily: u.typography.headingFont,
                          }}
                        >
                          {vm.titleBadge}
                        </span>
                      )}
                      {vm.fieldVisible.docNumber && (
                        <span
                          {...selectProps({ kind: 'field', fieldId: 'docNumber' }, 'invoice-field-docNumber')}
                          className={`text-[13px] leading-[20px] font-semibold tabular-nums whitespace-nowrap ${interactiveClass({ kind: 'field', fieldId: 'docNumber' })}`}
                          style={{ fontFamily: u.typography.monoFont, color: u.colors.textColor }}
                        >
                          <bdi dir="ltr">{vm.invoiceNumber}</bdi>
                        </span>
                      )}
                      {vm.fieldVisible.paymentSummary && (
                        <span
                          {...selectProps({ kind: 'field', fieldId: 'paymentSummary' }, 'invoice-field-paymentSummary')}
                          className={`text-[12px] leading-[18px] whitespace-nowrap ${interactiveClass({ kind: 'field', fieldId: 'paymentSummary' })}`}
                          style={{ color: u.colors.mutedColor }}
                        >
                          {vm.paymentSummaryLine}
                        </span>
                      )}
                    </div>

                    {vm.qrImageData && vm.qrPendingNotice && <small className="max-w-24 text-[10px]">{vm.qrPendingNotice}</small>}
                    {vm.qrImageData && (
                      <div
                        {...selectProps({ kind: 'field', fieldId: 'qrCode' }, 'invoice-field-qrCode')}
                        className={`p-1 rounded-[6px] border border-[#737783] bg-white shrink-0 flex items-center justify-center ${interactiveClass({ kind: 'field', fieldId: 'qrCode' })}`}
                        style={{ width: `${u.page.qrSizePx}px`, height: `${u.page.qrSizePx}px` }}
                        aria-label={isRTL ? 'رمز الاستجابة السريعة للفاتورة' : 'Invoice QR Code'}
                      >
                        <img
                          src={vm.qrImageData}
                          alt={isRTL ? 'رمز QR للفاتورة' : 'Invoice QR'}
                          className="w-full h-full object-contain"
                          style={{ imageRendering: 'pixelated' }}
                        />
                      </div>
                    )}
                  </div>
                </header>
              ) : (
                <header className="flex items-center justify-between gap-4 pb-3 border-b-2 border-[#191B21]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="text-[15px] font-bold truncate"
                      style={{ fontFamily: u.typography.headingFont, color: u.colors.textColor }}
                    >
                      {vm.company.name}
                    </span>
                    <span className="text-[12px]" style={{ color: u.colors.mutedColor }}>— {vm.partyBox.name}</span>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    {vm.fieldVisible.docBadge && (
                      <span
                        className="px-2.5 py-0.5 rounded text-[12px] font-bold"
                        style={{ backgroundColor: vm.accentColor, color: '#FFFFFF' }}
                      >
                        {vm.titleBadge}
                      </span>
                    )}
                    {vm.fieldVisible.docNumber && (
                      <span
                        className="text-[13px] font-semibold tabular-nums"
                        style={{ fontFamily: u.typography.monoFont, color: u.colors.textColor }}
                      >
                        <bdi dir="ltr">{vm.invoiceNumber}</bdi>
                      </span>
                    )}
                  </div>
                </header>
              )}

              {renderCustomBlocks('header', pageInfo)}

              {page.isFirstPage && vm.banners.length > 0 && (
                <div className="flex flex-col gap-2">
                  {vm.banners.map((banner, idx) => {
                    const palette = bannerColors(banner.kind);
                    return (
                      <div
                        key={idx}
                        role="status"
                        data-testid={`invoice-banner-${banner.kind}`}
                        className="rounded-[6px] border px-3 py-2 text-[12px] leading-[18px]"
                        style={{
                          backgroundColor: palette.bg,
                          borderColor: palette.border,
                          color: palette.title,
                        }}
                      >
                        <p className="font-bold">{banner.title}</p>
                        {banner.detail && (
                          <p className="mt-0.5 text-[11px]" style={{ color: palette.detail }}>
                            {banner.detail}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        };

        const renderDetailsSection = () => {
          if (!u.sections.details.visible) return null;
          if (!matchesDisplayRule({ pageVisibility: u.sections.details.pageVisibility || 'first' }, type, isRTL, pageInfo)) {
            return null;
          }
          const showParty = vm.fieldVisible.partyBox;
          const showIssue = vm.fieldVisible.issueBox;
          if (!showParty && !showIssue && vm.customBlocksByZone.details.length === 0) return null;

          const secTarget: DesignerSelection = { kind: 'section', sectionId: 'details' };
          const secSelect = selectProps(secTarget, 'invoice-section-details');

          return (
            <div key="details" className="flex flex-col gap-3">
              {(showParty || showIssue) && (
                <section
                  {...secSelect}
                  aria-label={isRTL ? 'بيانات الطرف والفاتورة' : 'Party & Invoice Metadata'}
                  className={`grid grid-cols-12 gap-4 ${interactiveClass(secTarget)}`}
                  style={{ ...sectionStyle('details'), ...(secSelect.style || {}) }}
                >
                  {showParty && (
                    <div
                      {...selectProps({ kind: 'field', fieldId: 'partyBox' }, 'invoice-field-partyBox')}
                      className={`${showIssue ? 'col-span-7' : 'col-span-12'} rounded-[6px] border p-3.5 flex flex-col gap-1.5 ${interactiveClass({ kind: 'field', fieldId: 'partyBox' })}`}
                      style={{ backgroundColor: u.colors.partyBoxBg, borderColor: u.colors.borderColor }}
                    >
                      <div className="flex items-center justify-between gap-2 border-b pb-1.5" style={{ borderColor: u.colors.borderColor }}>
                        <span className="text-[12px] font-medium" style={{ color: u.colors.mutedColor }}>{vm.partyBox.heading}</span>
                        {vm.partyBox.code && (
                          <span
                            {...selectProps({ kind: 'field', fieldId: 'partyCode' }, 'invoice-field-partyCode')}
                            className={`text-[12px] font-semibold tabular-nums ${interactiveClass({ kind: 'field', fieldId: 'partyCode' })}`}
                            style={{ fontFamily: u.typography.monoFont, color: u.colors.textColor }}
                          >
                            <bdi dir="ltr">{vm.partyBox.code}</bdi>
                          </span>
                        )}
                      </div>
                      <p className="text-[15px] leading-[22px] font-semibold pt-0.5 break-words" style={{ color: u.colors.textColor }}>
                        {vm.partyBox.name}
                      </p>
                      {vm.partyBox.addressPhoneLine && (
                        <p
                          {...selectProps({ kind: 'field', fieldId: 'partyAddressPhone' }, 'invoice-field-partyAddressPhone')}
                          className={`text-[12px] leading-[18px] break-words ${interactiveClass({ kind: 'field', fieldId: 'partyAddressPhone' })}`}
                          style={{ color: u.colors.mutedColor }}
                        >
                          {vm.partyBox.addressPhoneLine}
                        </p>
                      )}
                      {vm.partyBox.taxLineValue && (
                        <p
                          {...selectProps({ kind: 'field', fieldId: 'partyTaxId' }, 'invoice-field-partyTaxId')}
                          className={`text-[12px] leading-[18px] ${interactiveClass({ kind: 'field', fieldId: 'partyTaxId' })}`}
                          style={{ color: u.colors.textColor }}
                        >
                          {vm.partyBox.taxLineLabel}{' '}
                          <span className="text-[13px] font-medium tabular-nums" style={{ fontFamily: u.typography.monoFont }}>
                            <bdi dir="ltr">{vm.partyBox.taxLineValue}</bdi>
                          </span>
                        </p>
                      )}
                    </div>
                  )}

                  {showIssue && (
                    <div
                      {...selectProps({ kind: 'field', fieldId: 'issueBox' }, 'invoice-field-issueBox')}
                      className={`${showParty ? 'col-span-5' : 'col-span-12'} rounded-[6px] border p-3.5 flex flex-col justify-between gap-1.5 bg-white ${interactiveClass({ kind: 'field', fieldId: 'issueBox' })}`}
                      style={{ borderColor: u.colors.borderColor }}
                    >
                      <div className="flex items-center justify-between gap-2 border-b pb-1.5" style={{ borderColor: u.colors.borderColor }}>
                        <span className="text-[12px] font-medium" style={{ color: u.colors.mutedColor }}>{vm.issueBox.heading}</span>
                        {vm.issueBox.branchLabel && (
                          <span
                            {...selectProps({ kind: 'field', fieldId: 'branch' }, 'invoice-field-branch')}
                            className={`text-[12px] font-semibold truncate ${interactiveClass({ kind: 'field', fieldId: 'branch' })}`}
                            style={{ color: u.colors.textColor }}
                          >
                            {vm.issueBox.branchLabel}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-col gap-1 pt-0.5">
                        {vm.issueBox.rows.map((row, idx) => (
                          <div
                            key={idx}
                            {...(row.fieldId ? selectProps({ kind: 'field', fieldId: row.fieldId }, `invoice-field-${row.fieldId}`) : {})}
                            className={`flex items-center justify-between gap-2 text-[12px] leading-[18px] ${row.fieldId ? interactiveClass({ kind: 'field', fieldId: row.fieldId }) : ''}`}
                          >
                            <span className="shrink-0" style={{ color: u.colors.mutedColor }}>{row.label}</span>
                            <span
                              className="font-medium text-end truncate tabular-nums"
                              style={{
                                color: u.colors.textColor,
                                ...(row.mono ? { fontFamily: u.typography.monoFont, fontSize: '12px' } : {}),
                              }}
                            >
                              {row.mono ? <bdi dir="ltr">{row.value}</bdi> : row.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}
              {renderCustomBlocks('details', pageInfo)}
            </div>
          );
        };

        const renderItemsSection = () => {
          if (!u.sections.items.visible) return null;
          const showTable = page.rows.length > 0 || (page.isFirstPage && invoice.items.length === 0);
          if (!showTable && !(page.isFirstPage && vm.exchangeReturnedSection)) return null;

          const secTarget: DesignerSelection = { kind: 'section', sectionId: 'items' };
          const secSelect = selectProps(secTarget, 'invoice-section-items');

          return (
            <div key="items" className="flex flex-col gap-3">
              {renderCustomBlocks('before_items', pageInfo)}

              {page.isFirstPage && vm.exchangeReturnedSection && (
                <section className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-[12px] font-semibold" style={{ color: u.colors.textColor }}>
                    <span>{vm.exchangeReturnedSection.heading}</span>
                    {vm.exchangeReturnedSection.warehouseLabel && (
                      <span className="font-normal" style={{ color: u.colors.mutedColor }}>{vm.exchangeReturnedSection.warehouseLabel}</span>
                    )}
                  </div>
                  <div className="rounded-[6px] border overflow-hidden" style={{ borderColor: u.table.borderColor }}>
                    <table className="w-full border-collapse text-start">
                      <thead style={{ backgroundColor: u.table.headerBg, borderBottom: `2px solid ${u.table.borderColor}` }}>
                        <tr>
                          <th className={`px-2 py-2 text-[12px] font-semibold text-center w-9 ${cellDividerClass}`} style={{ color: u.table.headerText, borderColor: u.colors.borderColor }}>#</th>
                          <th className={`px-2 py-2 text-[12px] font-semibold whitespace-nowrap ${cellDividerClass}`} style={{ color: u.table.headerText, borderColor: u.colors.borderColor }}>{vm.tableHeaders.code}</th>
                          <th className={`px-3 py-2 text-[12px] font-semibold ${cellDividerClass}`} style={{ color: u.table.headerText, borderColor: u.colors.borderColor }}>{vm.tableHeaders.description}</th>
                          <th className={`px-2 py-2 text-[12px] font-semibold text-center whitespace-nowrap ${cellDividerClass}`} style={{ color: u.table.headerText, borderColor: u.colors.borderColor }}>{vm.tableHeaders.qty}</th>
                          <th className={`px-2 py-2 text-[12px] font-semibold whitespace-nowrap ${cellDividerClass}`} style={{ color: u.table.headerText, borderColor: u.colors.borderColor }}>{vm.tableHeaders.unitPrice}</th>
                          <th className="px-3 py-2 text-[12px] font-semibold whitespace-nowrap" style={{ color: u.table.headerText }}>{vm.tableHeaders.total}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y" style={{ borderColor: u.colors.borderColor }}>
                        {vm.exchangeReturnedSection.rows.map(r => (
                          <tr key={r.index}>
                            <td className={`px-2 py-2 text-[12px] text-center tabular-nums ${cellDividerClass}`} style={{ color: u.colors.mutedColor, borderColor: u.colors.borderColor }}>{r.index}</td>
                            <td className={`px-2 py-2 text-[12px] tabular-nums whitespace-nowrap ${cellDividerClass}`} style={{ fontFamily: u.typography.monoFont, color: u.colors.textColor, borderColor: u.colors.borderColor }}><bdi dir="ltr">{r.code}</bdi></td>
                            <td className={`px-3 py-2 text-[13px] break-words ${cellDividerClass}`} style={{ color: u.colors.textColor, borderColor: u.colors.borderColor }}>{r.name}</td>
                            <td className={`px-2 py-2 text-[13px] text-center tabular-nums whitespace-nowrap ${cellDividerClass}`} style={{ color: u.colors.textColor, borderColor: u.colors.borderColor }}><bdi dir="ltr">{r.qty}</bdi></td>
                            <td className={`px-2 py-2 text-[13px] tabular-nums whitespace-nowrap ${cellDividerClass}`} style={{ color: u.colors.textColor, borderColor: u.colors.borderColor }}><bdi dir="ltr">{r.unitPrice}</bdi></td>
                            <td className="px-3 py-2 text-[13px] font-semibold tabular-nums whitespace-nowrap" style={{ color: u.colors.textColor }}><bdi dir="ltr">{r.total}</bdi></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {showTable && (
                <section
                  {...secSelect}
                  aria-label={isRTL ? 'جدول الأصناف والخدمات' : 'Line Items Table'}
                  className={`flex flex-col gap-1.5 ${interactiveClass(secTarget)}`}
                  style={{ ...sectionStyle('items'), ...(secSelect.style || {}) }}
                >
                  {page.isFirstPage && vm.replacementTableHeading && (
                    <p className="text-[12px] font-semibold" style={{ color: u.colors.textColor }}>{vm.replacementTableHeading}</p>
                  )}
                  <div className="rounded-[6px] border overflow-hidden" style={{ borderColor: u.table.borderColor }}>
                    <table
                      className="w-full border-collapse table-fixed text-start"
                      style={{ fontSize: `${u.typography.tableFontSize}px` }}
                    >
                      <colgroup>
                        {vm.activeColumns.map(col => (
                          <col key={col.id} style={{ width: `${col.normalizedWidthPct}%` }} />
                        ))}
                      </colgroup>
                      {(page.isFirstPage || u.table.repeatHeaderOnPages) && (
                        <thead
                          style={{
                            backgroundColor: u.table.headerBg,
                            borderBottom: `2px solid ${u.table.borderColor}`,
                          }}
                        >
                          <tr>
                            {vm.activeColumns.map((col, idx) => {
                              const colTarget: DesignerSelection = { kind: 'column', columnId: col.id };
                              const colSel = selectProps(colTarget, `invoice-col-header-${col.field}`);
                              const isLast = idx === vm.activeColumns.length - 1;
                              return (
                                <th
                                  key={col.id}
                                  scope="col"
                                  {...colSel}
                                  className={`px-2 py-2 text-[12px] font-semibold ${!isLast ? cellDividerClass : ''} ${interactiveClass(colTarget)}`}
                                  style={{
                                    color: u.table.headerText,
                                    borderColor: u.colors.borderColor,
                                    textAlign: textAlignCss(col.align),
                                    ...(colSel.style || {}),
                                  }}
                                >
                                  {col.label}
                                </th>
                              );
                            })}
                          </tr>
                        </thead>
                      )}
                      <tbody className="divide-y" style={{ borderColor: u.colors.borderColor }}>
                        {page.rows.length === 0 ? (
                          <tr>
                            <td colSpan={vm.activeColumns.length} className="px-3 py-5 text-center text-[13px]" style={{ color: u.colors.mutedColor }}>
                              {isRTL ? 'لا توجد بنود في هذا المستند' : 'No line items in this document'}
                            </td>
                          </tr>
                        ) : (
                          page.rows.map((row, rIdx) => (
                            <tr
                              key={row.index}
                              className="align-top"
                              style={u.table.stripedRows && rIdx % 2 === 1 ? { backgroundColor: '#FAF9FF' } : undefined}
                            >
                              {vm.activeColumns.map((col, cIdx) => {
                                const cell = resolveItemColumnCell(col, row, isRTL);
                                const isLast = cIdx === vm.activeColumns.length - 1;
                                const isDesc = col.field === 'description';
                                return (
                                  <td
                                    key={col.id}
                                    className={`px-2 py-2 tabular-nums ${!isLast ? cellDividerClass : ''} ${
                                      isDesc
                                        ? (u.table.wrapDescription ? 'break-words' : 'truncate')
                                        : col.field === 'code'
                                          ? 'break-all'
                                          : 'whitespace-nowrap'
                                    }`}
                                    style={{
                                      borderColor: u.colors.borderColor,
                                      textAlign: textAlignCss(col.align),
                                      color: cell.muted ? u.colors.mutedColor : u.colors.textColor,
                                      fontWeight: cell.bold ? 600 : 400,
                                      fontFamily: cell.mono ? u.typography.monoFont : undefined,
                                      fontSize: col.field === 'code' || col.field === 'index' ? '12px' : undefined,
                                    }}
                                  >
                                    {isDesc ? (
                                      <div className="flex flex-col">
                                        <span className={u.table.wrapDescription ? 'break-words leading-[20px]' : 'truncate leading-[20px]'}>
                                          {cell.text}
                                        </span>
                                        {cell.subline && (
                                          <span className="text-[11.5px] leading-[17px] break-words" style={{ color: u.colors.mutedColor }}>
                                            {cell.subline}
                                          </span>
                                        )}
                                      </div>
                                    ) : cell.forceLtr ? (
                                      <bdi dir="ltr">{cell.text}</bdi>
                                    ) : (
                                      cell.text
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>
          );
        };

        const renderTotalsSection = () => {
          if (!u.sections.totals.visible || !page.showSummary) return null;
          const secTarget: DesignerSelection = { kind: 'section', sectionId: 'totals' };
          const secSelect = selectProps(secTarget, 'invoice-section-totals');

          return (
            <div key="totals" className="flex flex-col gap-3">
              <section
                {...secSelect}
                aria-label={isRTL ? 'الملخص المالي وحساب الطرف' : 'Financial Summary & Party Balance'}
                data-testid="invoice-summary-section"
                className={`grid grid-cols-12 gap-4 items-start ${interactiveClass(secTarget)}`}
                style={{ ...sectionStyle('totals'), ...(secSelect.style || {}) }}
              >
                {/* Side Column (5 cols): Tenders, Statement Activity, Notes, Side Custom Blocks */}
                <div className="col-span-5 flex flex-col gap-3">
                  {vm.tendersCard && (
                    <div
                      {...selectProps({ kind: 'field', fieldId: 'tendersCard' }, 'invoice-field-tendersCard')}
                      className={`rounded-[6px] border p-3 bg-white flex flex-col gap-1.5 ${interactiveClass({ kind: 'field', fieldId: 'tendersCard' })}`}
                      style={{ borderColor: u.colors.borderColor }}
                    >
                      <p className="text-[12px] font-semibold border-b pb-1" style={{ color: u.colors.textColor, borderColor: u.colors.borderColor }}>
                        {vm.tendersCard.heading}
                      </p>
                      {vm.tendersCard.rows.map((row, idx) => (
                        <div key={idx} className="flex items-center justify-between gap-2 text-[12px]">
                          <span className="truncate" style={{ color: u.colors.mutedColor }}>{row.label}</span>
                          <span className="font-medium tabular-nums whitespace-nowrap" style={{ color: u.colors.textColor }}>
                            <bdi dir="ltr">{row.value}</bdi>
                          </span>
                        </div>
                      ))}
                      {vm.tendersCard.tenderedLine && (
                        <div className="flex items-center justify-between gap-2 text-[12px] pt-1 border-t" style={{ borderColor: u.colors.borderColor }}>
                          <span style={{ color: u.colors.mutedColor }}>{vm.tendersCard.tenderedLine.label}</span>
                          <span className="font-medium tabular-nums whitespace-nowrap" style={{ color: u.colors.textColor }}>
                            <bdi dir="ltr">{vm.tendersCard.tenderedLine.value}</bdi>
                          </span>
                        </div>
                      )}
                      {vm.tendersCard.changeLine && (
                        <div className="flex items-center justify-between gap-2 text-[12px]">
                          <span style={{ color: u.colors.mutedColor }}>{vm.tendersCard.changeLine.label}</span>
                          <span className="font-semibold text-[#006C47] tabular-nums whitespace-nowrap">
                            <bdi dir="ltr">{vm.tendersCard.changeLine.value}</bdi>
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {vm.subsequentPaymentsCard && (
                    <div
                      className="rounded-[6px] border p-3 flex flex-col gap-1.5"
                      style={{ backgroundColor: u.colors.partyBoxBg, borderColor: u.colors.borderColor }}
                    >
                      <p className="text-[12px] font-semibold text-[#00377D] border-b pb-1" style={{ borderColor: u.colors.borderColor }}>
                        {vm.subsequentPaymentsCard.heading}
                      </p>
                      {vm.subsequentPaymentsCard.rows.map((row, idx) => (
                        <div key={idx} className="flex items-center justify-between gap-2 text-[11.5px]">
                          <span className="truncate" style={{ color: u.colors.textColor }}>
                            {row.label} <span style={{ color: u.colors.mutedColor }}>({row.date})</span>
                          </span>
                          <span className="font-semibold text-[#006C47] tabular-nums whitespace-nowrap">
                            <bdi dir="ltr">{row.value}</bdi>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {vm.adjustmentsCard && (
                    <div
                      className="rounded-[6px] border p-3 flex flex-col gap-1.5"
                      style={{ backgroundColor: u.colors.partyBoxBg, borderColor: u.colors.borderColor }}
                    >
                      <p className="text-[12px] font-semibold border-b pb-1" style={{ color: u.colors.textColor, borderColor: u.colors.borderColor }}>
                        {vm.adjustmentsCard.heading}
                      </p>
                      {vm.adjustmentsCard.rows.map((row, idx) => (
                        <div key={idx} className="flex flex-col gap-0.5 text-[11.5px] pb-1 border-b last:border-b-0 last:pb-0" style={{ borderColor: u.colors.borderColor }}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold" style={{ color: u.colors.textColor }}>{row.title}</span>
                            <span className="font-mono font-semibold tabular-nums whitespace-nowrap" style={{ color: u.colors.textColor }}>
                              <bdi dir="ltr">{row.value}</bdi>
                            </span>
                          </div>
                          <span className="break-words" style={{ color: u.colors.mutedColor }}>{row.detail}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {vm.notesCard && (
                    <div
                      {...selectProps({ kind: 'field', fieldId: 'notesCard' }, 'invoice-field-notesCard')}
                      className={`rounded-[6px] border p-3 bg-white flex flex-col gap-1 ${interactiveClass({ kind: 'field', fieldId: 'notesCard' })}`}
                      style={{ borderColor: u.colors.borderColor }}
                    >
                      <p className="text-[12px] font-semibold border-b pb-1" style={{ color: u.colors.textColor, borderColor: u.colors.borderColor }}>
                        {vm.notesCard.heading}
                      </p>
                      {vm.notesCard.lines.map((line, idx) => (
                        <p key={idx} className="text-[12px] leading-[18px] break-words" style={{ color: u.colors.mutedColor }}>
                          {line}
                        </p>
                      ))}
                    </div>
                  )}

                  {renderCustomBlocks('side_column', pageInfo)}
                </div>

                {/* Main Financial Summary Box (7 cols) */}
                <div className="col-span-7 rounded-[6px] border-2 border-[#191B21] overflow-hidden bg-white">
                  <div className="p-3.5 flex flex-col gap-2 bg-white">
                    {vm.summaryTopRows.map(row => (
                      <div
                        key={row.id}
                        {...(row.fieldId ? selectProps({ kind: 'field', fieldId: row.fieldId }, `invoice-field-${row.fieldId}`) : {})}
                        className={`flex items-center justify-between gap-3 text-[13.5px] leading-[20px] ${row.fieldId ? interactiveClass({ kind: 'field', fieldId: row.fieldId }) : ''}`}
                      >
                        <span style={{ color: u.colors.mutedColor }}>{row.label}</span>
                        <span className="tabular-nums whitespace-nowrap" style={{ color: u.colors.textColor }}>
                          <bdi dir="ltr">{row.value}</bdi>
                        </span>
                      </div>
                    ))}
                    {vm.fieldVisible.netInvoice && (
                      <div
                        {...selectProps({ kind: 'field', fieldId: 'netInvoice' }, 'invoice-field-netInvoice')}
                        className={`flex items-center justify-between gap-3 pt-2 mt-1 border-t border-[#737783] ${interactiveClass({ kind: 'field', fieldId: 'netInvoice' })}`}
                      >
                        <span
                          className="text-[15px] font-bold"
                          style={{ color: vm.accentColor, fontFamily: u.typography.headingFont }}
                        >
                          {vm.netInvoiceRow.label}
                        </span>
                        <span
                          className="text-[18px] font-bold tabular-nums whitespace-nowrap"
                          style={{ color: vm.accentColor, fontFamily: u.typography.headingFont }}
                        >
                          <bdi dir="ltr">{vm.netInvoiceRow.value}</bdi>
                        </span>
                      </div>
                    )}
                  </div>

                  {vm.summaryMiddleRows.length > 0 && (
                    <div
                      className="p-3.5 border-t border-[#737783] flex flex-col gap-2"
                      style={{ backgroundColor: u.colors.summaryMidBg }}
                    >
                      {vm.summaryMiddleRows.map(row => (
                        <div
                          key={row.id}
                          {...(row.fieldId ? selectProps({ kind: 'field', fieldId: row.fieldId }, `invoice-field-${row.fieldId}`) : {})}
                          className={`flex items-center justify-between gap-3 text-[13.5px] leading-[20px] ${row.dividerBefore ? 'pt-2 mt-0.5 border-t' : ''} ${row.fieldId ? interactiveClass({ kind: 'field', fieldId: row.fieldId }) : ''}`}
                          style={row.dividerBefore ? { borderColor: u.colors.borderColor } : undefined}
                        >
                          <span style={{ color: u.colors.textColor }}>{row.label}</span>
                          <span
                            className={`tabular-nums whitespace-nowrap ${row.bold ? 'font-semibold' : 'font-medium'}`}
                            style={{ color: summaryToneColor(row.tone, u.colors.textColor, u.colors.mutedColor) }}
                          >
                            <bdi dir="ltr">{row.value}</bdi>
                          </span>
                        </div>
                      ))}
                      {!vm.tendersCard && (invoice.payments?.changeAmount ?? 0) > 0 && (
                        <>
                          <div className="flex items-center justify-between gap-3 text-[13.5px] leading-[20px] pt-2 mt-0.5 border-t" style={{ borderColor: u.colors.borderColor }}>
                            <span style={{ color: u.colors.mutedColor }}>
                              {isRTL ? 'المبلغ المُسلَّم من العميل' : 'Amount Tendered'}
                            </span>
                            <span className="tabular-nums whitespace-nowrap font-medium" style={{ color: u.colors.textColor }}>
                              <bdi dir="ltr">{formatMoney(invoice.payments!.tenderedAmount, vm.currencySymbol)}</bdi>
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-3 text-[13.5px] leading-[20px]">
                            <span style={{ color: u.colors.mutedColor }}>
                              {isRTL ? 'المتبقي للعميل (فكّة)' : 'Change Returned'}
                            </span>
                            <span className="tabular-nums whitespace-nowrap font-semibold text-[#006C47]">
                              <bdi dir="ltr">{formatMoney(invoice.payments!.changeAmount, vm.currencySymbol)}</bdi>
                            </span>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {vm.fieldVisible.finalBar && (
                    <div
                      {...selectProps({ kind: 'field', fieldId: 'finalBar' }, 'invoice-field-finalBar')}
                      className={`px-4 py-3.5 border-t-2 border-[#191B21] flex items-center justify-between gap-3 ${interactiveClass({ kind: 'field', fieldId: 'finalBar' })}`}
                      style={{
                        backgroundColor: vm.finalBar.isCreditInPartyFavor ? '#006C47' : vm.accentColor,
                        color: '#FFFFFF',
                      }}
                    >
                      <div className="flex flex-col min-w-0">
                        <span
                          className="text-[15px] leading-[22px] font-bold"
                          style={{ fontFamily: u.typography.headingFont }}
                        >
                          {vm.finalBar.title}
                        </span>
                        <span className="text-[11.5px] leading-[17px] opacity-90">
                          {vm.finalBar.subtitle}
                        </span>
                      </div>
                      <span
                        data-testid="invoice-final-balance"
                        className="text-[21px] leading-[28px] font-bold tabular-nums whitespace-nowrap"
                        style={{ fontFamily: u.typography.headingFont }}
                      >
                        <bdi dir="ltr">{vm.finalBar.value}</bdi>
                      </span>
                    </div>
                  )}
                </div>
              </section>

              {renderCustomBlocks('after_summary', pageInfo)}
            </div>
          );
        };

        const bodySections = vm.sectionOrder.filter(sec => sec !== 'footer');
        const renderBodySection = (sec: InvoiceSectionId) => {
          if (sec === 'header') return renderHeaderSection();
          if (sec === 'details') return renderDetailsSection();
          if (sec === 'items') return renderItemsSection();
          if (sec === 'totals') return renderTotalsSection();
          return null;
        };

        const footerTarget: DesignerSelection = { kind: 'section', sectionId: 'footer' };
        const footerSelect = selectProps(footerTarget, 'invoice-section-footer');

        return (
          <article
            key={page.pageNumber}
            data-testid={`invoice-a4-page-${page.pageNumber}`}
            onClick={interactive && onSelectTarget ? () => onSelectTarget({ kind: 'page' }) : undefined}
            className="invoice-sheet relative w-full box-border bg-white text-[#191B21] border border-[#C3C6D4] shadow-sm flex flex-col justify-between overflow-hidden"
            style={{
              maxWidth: `${A4_WIDTH_PX}px`,
              minHeight: vm.pagination.totalPages > 1 ? '1040px' : undefined,
              padding: `${u.page.paddingPx}px`,
              backgroundColor: '#FFFFFF',
              color: u.colors.textColor,
            }}
          >
            {vm.watermarkText && (
              <div
                aria-hidden="true"
                data-testid="invoice-sample-watermark"
                className="pointer-events-none select-none absolute inset-0 flex items-center justify-center z-20"
              >
                <span
                  className="text-[36px] font-extrabold tracking-widest uppercase border-4 rounded-xl px-6 py-2 opacity-[0.14] -rotate-24"
                  style={{
                    color: vm.accentColor,
                    borderColor: vm.accentColor,
                    fontFamily: u.typography.headingFont,
                  }}
                >
                  {vm.watermarkText}
                </span>
              </div>
            )}

            <div className="relative z-10 flex flex-col" style={{ gap: `${u.page.sectionGapPx}px` }}>
              {bodySections.map(renderBodySection)}
            </div>

            {u.sections.footer.visible && (
              <div className="relative z-10 mt-5 flex flex-col gap-2">
                {renderCustomBlocks('footer', pageInfo)}
                <footer
                  {...footerSelect}
                  className={`pt-3 border-t flex items-center justify-between gap-3 text-[12px] ${interactiveClass(footerTarget)}`}
                  style={{ borderColor: u.colors.borderColor, color: u.colors.mutedColor, ...sectionStyle('footer'), ...(footerSelect.style || {}) }}
                >
                  <span
                    {...selectProps({ kind: 'field', fieldId: 'thankYou' }, 'invoice-field-thankYou')}
                    className={`truncate ${interactiveClass({ kind: 'field', fieldId: 'thankYou' })}`}
                  >
                    {vm.footer.thankYou}
                  </span>
                  {vm.fieldVisible.pageNumbers && vm.pagination.totalPages > 1 && (
                    <span
                      {...selectProps({ kind: 'field', fieldId: 'pageNumbers' }, 'invoice-field-pageNumbers')}
                      className={`text-[11.5px] font-medium tabular-nums whitespace-nowrap ${interactiveClass({ kind: 'field', fieldId: 'pageNumbers' })}`}
                      style={{ fontFamily: `${u.typography.monoFont}, ${u.typography.bodyFont}`, color: u.colors.textColor }}
                    >
                      {vm.footer.pageLabel(page.pageNumber, page.totalPages)}
                    </span>
                  )}
                  <div className="flex items-center gap-1.5 shrink-0">
                    <img
                      src={fatoraLogoUrl}
                      alt="Fatora ERP"
                      className="w-5 h-5 rounded-sm object-contain shrink-0"
                      style={{ transform: 'none' }}
                    />
                    <span className="whitespace-nowrap">{vm.footer.issuedByFatora}</span>
                  </div>
                </footer>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
