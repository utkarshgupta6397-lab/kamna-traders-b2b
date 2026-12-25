import { jsPDF } from 'jspdf';
import { isNettingTransaction } from './customer-statement';
import type { CustomerLayoutDiagnostics } from '../recovery/portfolio-recovery-metrics';
import {
  calculateMonthlyNetMovement,
  getMonthlyNetMovementPresentation,
} from './monthly-summary';
import {
  extractIsoDatePart,
  formatDisplayDateIST,
  resolveEffectiveStatementPeriod,
} from './statement-filename';
import {
  buildRollingFiveMonthChartData,
  measureTrendChartDimensions,
  renderMonthlyTrendChart,
} from './statement-trend-chart';
export type Customer = {
  contactId: string;
  contactName: string;
  companyName?: string;
  gstNo?: string;
  mobile?: string;
  email?: string;
  outstandingReceivable?: number;
  outstandingReceivableFormatted?: string;
  associatedVendorId?: string;
  outstandingPayable?: number;
  unusedCreditsPayable?: number;
  unusedCreditsReceivable?: number;
  billingAddress?: string;
};

export type Transaction = {
  id: string;
  type: 'invoice' | 'payment' | 'bill' | 'vendor_payment' | 'journal' | 'payment_refund';
  date: string;
  datetime?: string;
  timestamp?: number;
  description: string;
  amount: number;
  debit?: number;
  credit?: number;
  netEffect: number;
  customerNetEffect?: number;
  vendorNetEffect?: number;
  balanceAfter: number;
  isVerified?: boolean;
  zohoUrl?: string;
  appliedBills?: { billNumber: string; appliedAmount: number }[];
  appliedInvoices?: { invoiceNumber: string; invoiceId?: string; amountApplied: number; date?: string }[];
  notes?: string;
  entryNumber?: string;
  referenceNumber?: string;
  paymentId?: string;
  paymentNumber?: string;
  paymentMode?: string;
  paymentReference?: string;
  paymentDescription?: string;
  invoiceNumber?: string;
};

export type Telemetry = {
  customerApiCalls: number;
  invoiceApiCalls: number;
  paymentApiCalls: number;
  billApiCalls: number;
  totalApiCalls: number;
  rawInvoicesFetched: number;
  validInvoicesAfterFilter: number;
  rawPaymentsFetched?: number;
  validPaymentsAfterFilter?: number;
  rawBillsFetched: number;
  validBillsAfterFilter: number;
  debugReceivable: number;
  debugPayable: number;
  debugNetClosingBalance: number;
  debugIsHybrid: boolean;
};

export type Statement = {
  customer: Customer;
  openingBalance: number;
  closingBalance: number;
  outstandingReceivable: number;
  outstandingPayable: number;
  isHybrid: boolean;
  transactions: Transaction[];
  transactionCount: number;
  unpaidInvoices: any[];
  isTruncated: boolean;
  telemetry: Telemetry;
};

// ─── Formatting Helpers ──────────────────────────────────────────────────────

function fmt(n: number) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(Math.abs(n));
}

function fmtBalance(n: number) {
  if (n === 0) return '\u20b90.00';
  const val = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(n));
  return n > 0 ? val : `-${val}`;
}

export function getOpeningBalancePresentation(n: number): { label: string; amount: string; isCredit: boolean } {
  if (n < 0) {
    return {
      label: 'Advance Balance',
      amount: fmt(n),
      isCredit: true,
    };
  }
  return {
    label: 'Opening Balance',
    amount: fmtBalance(n),
    isCredit: false,
  };
}

export function cleanDescription(desc: string, type: string): string {
  if (!desc) return desc;
  if (type === 'payment') {
    return desc.replace(/^(customer\s+)?payment\s*[-\u2013]\s*/i, '').trim();
  }
  if (type === 'invoice' || type === 'bill') {
    return desc.replace(/^(invoice|bill)\s+/i, '').trim();
  }
  if (type === 'vendor_payment') {
    return desc.replace(/^payment made\s*[-\u2013]\s*/i, '').trim();
  }
  if (type === 'vendor_credit') {
    return desc.replace(/^vendor credit(\s+note)?\s*[-\u2013]?\s*/i, '').trim();
  }
  return desc;
}

function parseRawDate(iso: string) {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const [, y, mStr, d] = match;
    const mNum = parseInt(mStr, 10);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return { y, m: months[mNum - 1], d };
  }
  return null;
}

export function fmtDate(iso: string) {
  if (!iso) return '\u2014';
  const raw = parseRawDate(iso);
  if (raw) return `${raw.d} ${raw.m} ${raw.y}`;
  
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function pdfFmt(n: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(n));
}

export function pdfFmtBalance(n: number): string {
  if (n === 0) return '₹0.00';
  const val = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(n));
  return n > 0 ? val : `-${val}`;
}

// ─── Font & Logo Caching ─────────────────────────────────────────────────────

let cachedFontRegular: string | null = null;
let cachedFontBold: string | null = null;
let cachedLogoColor: string | null = null;
let cachedLogoEconomy: string | null = null;

const toBase64 = async (res: Response): Promise<string> => {
  if (typeof FileReader === 'undefined') {
    const ab = await res.arrayBuffer();
    return Buffer.from(ab).toString('base64');
  }
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64data = reader.result as string;
      const commaIndex = base64data.indexOf(',');
      resolve(commaIndex > -1 ? base64data.slice(commaIndex + 1) : base64data);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
};

export async function getCachedAssets() {
  if (!cachedFontRegular) {
    try {
      const res = await fetch('/fonts/NotoSans-Regular.ttf?v=4');
      if (res.ok) cachedFontRegular = await toBase64(res);
    } catch (e) { console.warn('Failed to load NotoSans Regular font', e); }
  }

  if (!cachedFontBold) {
    try {
      const res = await fetch('/fonts/NotoSans-Bold.ttf?v=4');
      if (res.ok) cachedFontBold = await toBase64(res);
    } catch (e) { console.warn('Failed to load NotoSans Bold font', e); }
  }

  if (!cachedLogoEconomy) {
    cachedLogoEconomy = await loadLogo();
  }

  return {
    fontRegular: cachedFontRegular,
    fontBold: cachedFontBold,
    logo: cachedLogoEconomy
  };
}

async function loadLogo(): Promise<string | null> {
  try {
    const svgRes = await fetch('/logo.svg');
    const svgText = await svgRes.text();
    const whiteSvg = svgText;
      
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 387;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const img = new Image();
      const blob = new Blob([whiteSvg], { type: 'image/svg+xml' });
      const url = URL.createObjectURL(blob);
      await new Promise<void>((resolve) => {
        img.onload = () => { ctx.drawImage(img, 0, 0, 400, 387); resolve(); };
        img.onerror = () => resolve();
        img.src = url;
      });
      URL.revokeObjectURL(url);
      return canvas.toDataURL('image/png');
    }
  } catch (e) {
    console.warn('Logo load failed', e);
  }
  return null;
}

// ─── PDF Renderer v4 — Finance Grade Professional ─────────────────────────────

export type StatementRenderContext = 'standalone' | 'portfolio-embedded';

export async function renderStatementToPdf(
  doc: any,       // jsPDF instance
  autoTable: any, // jspdf-autotable plugin
  s: Statement,
  options: {
    isExpanded: boolean;
    clipFromIndex: number | null;
    isBatchRecovery?: boolean;
    renderContext?: StatementRenderContext;
    transactionLimit?: number;
    isBookletLayout?: boolean;
    singlePagePerCustomer?: boolean;
    showAllFiveMonths?: boolean;
    firmColors?: any;
    generatedBy?: string;
    startDate?: string | null;
    endDate?: string | null;
    fullTransactions?: Transaction[];
    fullOpeningBalance?: number;
    fullStatementStartDate?: string | null;
    chartAsOfDate?: string | Date;
  }
): Promise<{ startPage: number; endPage: number; diagnostics?: CustomerLayoutDiagnostics }> {
  const isEmbedded = (options.renderContext || 'standalone') === 'portfolio-embedded';
  const isBookletLayout = Boolean(options.isBookletLayout);
  const singlePagePerCustomer = options.singlePagePerCustomer ?? isEmbedded;
  const showAllFiveMonths = options.showAllFiveMonths ?? isEmbedded;
  const startPage: number = doc.internal.getNumberOfPages();
  // ─── Font Registration ────────────────────────────────────────────────────
  const { fontRegular, fontBold, logo } = await getCachedAssets();

  const isValidBase64Font = (b64: string | null) => {
    if (!b64 || b64.length < 1000) return false;
    try {
      const decoded = typeof window !== 'undefined' ? atob(b64.slice(0, 1000)) : Buffer.from(b64.slice(0, 1000), 'base64').toString('ascii');
      return !decoded.toLowerCase().includes('<!doctype') && !decoded.toLowerCase().includes('<html');
    } catch {
      return true;
    }
  };

  if (isValidBase64Font(fontRegular)) {
    try {
      doc.addFileToVFS('NotoSans-Regular.ttf', fontRegular!);
      doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
    } catch (e) {
      console.error('Failed to register NotoSans-Regular.ttf', e);
    }
  } else {
    console.error('Invalid font payload detected for Regular font. Aborting registration to prevent fallback corruption.');
  }

  if (isValidBase64Font(fontBold)) {
    try {
      doc.addFileToVFS('NotoSans-Bold.ttf', fontBold!);
      doc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
    } catch (e) {
      console.error('Failed to register NotoSans-Bold.ttf', e);
    }
  } else {
    console.error('Invalid font payload detected for Bold font. Aborting registration to prevent fallback corruption.');
  }

  const pdfFont = doc.getFontList()['NotoSans'] ? 'NotoSans' : 'helvetica';

  // Safe string width — falls back to char-count when font metrics aren't ready
  const safeWidth = (text: string, fontSize: number): number => {
    try {
      return doc.getStringUnitWidth(text) * fontSize / doc.internal.scaleFactor;
    } catch {
      return text.length * fontSize * 0.45 / doc.internal.scaleFactor;
    }
  };

  // ─── Page Geometry (Single Source of Truth) ───────────────────────────────
  const pageW           = doc.internal.pageSize.getWidth();
  const pageH           = doc.internal.pageSize.getHeight();
  const margin          = isBookletLayout ? 7.5 : 12; // 7.5mm on A5 booklet, 12mm on A4
  const colW            = pageW - margin * 2;
  const contLogoH       = 7.5;
  const contLogoY       = 6.5;
  const contDividerY    = contLogoY + contLogoH + 3; // 17.0 mm
  const contContentY    = contDividerY + 3.5;        // 20.5 mm
  const footerHeight    = isEmbedded ? (isBookletLayout ? 11 : 12.5) : 16;
  const footerClearance = isEmbedded ? 2.5 : 4;
  const footerY         = pageH - margin - footerHeight;
  const contentEndY     = footerY - footerClearance;
  const marginBottom    = pageH - contentEndY;       // exact AutoTable bottom margin

  // ─── Colour Palette ───────────────────────────────────────────────────────
  const cNavy:  [number, number, number] = [26,  39,  102];
  const cSlate: [number, number, number] = [100, 116, 139];
  const cDark:  [number, number, number] = [15,  23,  42];
  const cRed:   [number, number, number] = [220, 38,  38];
  const cGreen: [number, number, number] = [5,   150, 105];

  // ─── Clip / Truncation ───────────────────────────────────────────────────
  const allUnfilteredTxs = (s.transactions || []).filter(t => !isNettingTransaction(t));
  const totalTxCount = allUnfilteredTxs.length;
  let visibleTxs = s.transactions;
  let isTruncated = false;
  const isGroup = !!(s as any).isGroup;

  // ─── Effective Statement Period ──────────────────────────────────────────
  const effectivePeriod = resolveEffectiveStatementPeriod({
    startDate: options.startDate,
    endDate: options.endDate,
    statementStartDate: (s as any).statementStartDate,
    statementEndDate: (s as any).statementEndDate,
    transactions: allUnfilteredTxs,
  });

  // ─── Financial Summaries ─────────────────────────────────────────────────
  let openingBal = s.openingBalance;
  const txLimit = Math.max(1, options.transactionLimit ?? 15);
  if (options.isBatchRecovery) {
    visibleTxs = allUnfilteredTxs.slice(-txLimit);
    if (totalTxCount > txLimit) {
      isTruncated = true;
      openingBal = visibleTxs.length > 0
        ? (visibleTxs[0].balanceAfter - visibleTxs[0].netEffect)
        : s.closingBalance;
    }
  }

  // Displayed transaction date range (distinct from full retrieval period when truncated)
  const firstVisibleIso = visibleTxs.length > 0
    ? extractIsoDatePart(visibleTxs[0].date || visibleTxs[0].datetime)
    : null;
  const lastVisibleIso = visibleTxs.length > 0
    ? extractIsoDatePart(visibleTxs[visibleTxs.length - 1].date || visibleTxs[visibleTxs.length - 1].datetime)
    : null;
  let displayedPeriodStr =
    firstVisibleIso && lastVisibleIso
      ? `${formatDisplayDateIST(firstVisibleIso)} \u2013 ${formatDisplayDateIST(lastVisibleIso)}`
      : effectivePeriod.displayPeriod;

  // Detect whether the transaction cut starts mid-month (only for embedded portfolio statements)
  const firstVisibleMonthKey = firstVisibleIso ? firstVisibleIso.slice(0, 7) : '';
  let omittedInFirstMonth =
    isEmbedded && isTruncated && firstVisibleMonthKey
      ? allUnfilteredTxs
          .slice(0, Math.max(0, totalTxCount - txLimit))
          .filter((t) => extractIsoDatePart(t.date || t.datetime)?.slice(0, 7) === firstVisibleMonthKey)
          .length
      : 0;

  const openingPres   = getOpeningBalancePresentation(openingBal);
  let totalDebit    = visibleTxs
    .filter(t => Number(t.netEffect) > 0)
    .reduce((a, t) => a + Math.abs(Number(t.netEffect)), 0);
  let totalCredit   = visibleTxs
    .filter(t => Number(t.netEffect) < 0)
    .reduce((a, t) => a + Math.abs(Number(t.netEffect)), 0);
  let statementNetMovement = calculateMonthlyNetMovement(totalDebit, totalCredit);

  // ─── Y Cursor ────────────────────────────────────────────────────────────
  let currentY = 10;

  // ═════════════════════════════════════════════════════════════════════════
  // PAGE 1 HEADER — Single Customer Statement
  // ═════════════════════════════════════════════════════════════════════════
  if (!isGroup) {
    const logoH    = isEmbedded && isBookletLayout ? 8 : 10;
    const logoW    = logoH * (599 / 579);
    const logoY    = isEmbedded ? 7 : 8;

    // Logo
    if (logo) {
      doc.addImage(logo, 'PNG', margin, logoY, logoW, logoH);
    }

    // Left: Title block
    const titleX = margin + logoW + (isEmbedded && isBookletLayout ? 3 : 4);
    doc.setFontSize(isEmbedded && isBookletLayout ? 11 : 12);
    doc.setFont(pdfFont, 'bold');
    doc.setTextColor(...cDark);
    doc.text('Customer Statement', titleX, logoY + 4.2);

    doc.setFontSize(isEmbedded && isBookletLayout ? 6.8 : 7.5);
    doc.setFont(pdfFont, 'normal');
    doc.setTextColor(...cSlate);
    doc.text('Kamna Traders \u00b7 Receivables Ledger', titleX, logoY + (isEmbedded && isBookletLayout ? 7.6 : 8.5));

    // Right: Customer info block (wrapped up to 2 lines when embedded)
    const rightX = pageW - margin;
    const fsName = isEmbedded && isBookletLayout ? 8.5 : 10;
    doc.setFontSize(fsName);
    doc.setFont(pdfFont, 'bold');
    doc.setTextColor(...cDark);
    const cName = s.customer.contactName || 'Customer';
    const maxRightWidth = (pageW - margin * 2) * (isEmbedded ? 0.48 : 0.44);

    let infoY = logoY + 3.8;
    if (isEmbedded) {
      const nameLines = (doc.splitTextToSize(cName, maxRightWidth) as string[]).slice(0, 2);
      const nameLineH = isBookletLayout ? 3.5 : 4.0;
      nameLines.forEach((line, idx) => {
        doc.text(line, rightX, infoY + idx * nameLineH, { align: 'right' });
      });
      infoY += nameLines.length * nameLineH;
    } else {
      let trimmedName = cName;
      if (safeWidth(trimmedName, fsName) > maxRightWidth) {
        while (trimmedName.length > 0 && safeWidth(trimmedName + '...', fsName) > maxRightWidth) {
          trimmedName = trimmedName.slice(0, -1);
        }
        trimmedName += '...';
      }
      doc.text(trimmedName, rightX, logoY + 4, { align: 'right' });
      infoY = logoY + 8;
    }

    doc.setFontSize(isEmbedded && isBookletLayout ? 6.4 : 7.5);
    doc.setFont(pdfFont, 'normal');
    doc.setTextColor(...cSlate);
    const infoLineStep = isEmbedded && isBookletLayout ? 3.0 : 3.5;
    if (s.customer.gstNo) { 
      doc.text(`GST: ${s.customer.gstNo}`, rightX, infoY, { align: 'right' }); 
      infoY += infoLineStep; 
    }
    const rawMobile = s.customer.mobile;
    const hasValidPhone = rawMobile && rawMobile.trim() !== '' && rawMobile.trim() !== '0000000000';
    if (hasValidPhone && rawMobile) { 
      doc.text(`Ph: ${rawMobile.trim()}`, rightX, infoY, { align: 'right' }); 
      infoY += infoLineStep; 
    }

    let dividerY = logoY + 15.5;
    if (isEmbedded) {
      const leftBottom = logoY + (isBookletLayout ? 9.5 : 10.5);
      const metaY = Math.max(leftBottom, infoY - 0.5) + 1.5;
      dividerY = metaY + 2.5;
      // Store metaY on doc closure so metadata text is drawn after dynamic fitting selects final tx count
      (doc as any).__embeddedMetaY = metaY;
    } else {
      doc.setFontSize(7);
      doc.setFont(pdfFont, 'bold');
      doc.setTextColor(...cNavy);
      doc.text(`Statement Period: ${effectivePeriod.displayPeriod}`, titleX, logoY + 12.5);
    }

    // Navy divider line
    doc.setDrawColor(...cNavy);
    doc.setLineWidth(0.35);
    doc.line(margin, dividerY, pageW - margin, dividerY);

    currentY = dividerY + (isEmbedded ? 1.5 : 2.5);

  } else {
    // ═══════════════════════════════════════════════════════════════════════
    // GROUP STATEMENT HEADER (unchanged)
    // ═══════════════════════════════════════════════════════════════════════
    const headerH = 24;
    const logoH   = 14;
    const logoW   = logoH * (599 / 579);
    const logoY   = 12;
    if (logo) {
      doc.addImage(logo, 'PNG', margin, logoY, logoW, logoH);
    }

    const titleX = logo ? margin + logoW + 6 : margin;
    const rightX = pageW - margin;

    doc.setTextColor(...cDark);
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(14);
    doc.text('GROUP STATEMENT', titleX, logoY + 5);

    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...cSlate);
    doc.text('Kamna Traders \u00b7 Receivables Ledger', titleX, logoY + 10);
    doc.text('Combined Portfolio Statement', titleX, logoY + 10.5);

    const dateRangeStr = `Statement Period: ${effectivePeriod.displayPeriod}`;
    const genDateStr = `Generated: ${fmtDate(new Date().toISOString())}`;
    doc.setFontSize(7);
    doc.text(`${dateRangeStr}   \u00b7   ${genDateStr}`, titleX, logoY + 14.5);
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...cDark);
    doc.text('Combined Portfolio', rightX, logoY + 5, { align: 'right' });

    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...cSlate);
    doc.text(`Generated By: Kamna ERP System`, rightX, logoY + 10, { align: 'right' });

    doc.setDrawColor(...cNavy);
    doc.setLineWidth(0.3);
    doc.line(margin, headerH, pageW - margin, headerH);

    currentY = headerH + 8;

    // Included Firms
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...cDark);
    doc.text('Included Firms', margin, currentY);
    currentY += 6;

    const groupFirms = (s as any).groupFirms || [];
    groupFirms.forEach((stmt: any, idx: number) => {
      const firmName = stmt.customer.companyName || stmt.customer.contactName || 'Unknown Firm';
      const gstin    = stmt.customer.gstNo || '\u2014';
      const bal      = stmt.closingBalance;
      const fc       = options.firmColors?.[stmt.customer.contactId] || { hex: [100,116,139] };

      doc.setFillColor(...fc.hex);
      doc.rect(margin, currentY - 3, 2, 8, 'F');

      doc.setFont(pdfFont, 'bold');
      doc.setFontSize(8);
      doc.setTextColor(...cDark);
      doc.text(`${idx + 1}.  ${firmName}`, margin + 4, currentY);

      doc.setFont(pdfFont, 'normal');
      doc.setFontSize(7);
      doc.setTextColor(...cSlate);
      doc.text(`GSTIN : ${gstin}`, margin + 4, currentY + 4);

      doc.setFont(pdfFont, 'bold');
      doc.setFontSize(8);
      doc.setTextColor(
        bal > 0 ? cRed[0]   : bal < 0 ? cGreen[0] : cDark[0],
        bal > 0 ? cRed[1]   : bal < 0 ? cGreen[1] : cDark[1],
        bal > 0 ? cRed[2]   : bal < 0 ? cGreen[2] : cDark[2],
      );
      doc.text(pdfFmtBalance(bal), rightX, currentY + 2, { align: 'right' });

      doc.setFont(pdfFont, 'normal');
      doc.setFontSize(6);
      doc.setTextColor(...cSlate);
      doc.text('Outstanding :', rightX - safeWidth(pdfFmtBalance(bal), 8) - 2, currentY + 2, { align: 'right' });

      currentY += 8;
      if (idx < groupFirms.length - 1) {
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.2);
        doc.line(margin + 4, currentY, rightX, currentY);
        currentY += 5;
      } else {
        currentY += 3;
      }
      if (currentY > pageH - 40) { doc.addPage(); currentY = 15; }
    });

    currentY += 8;

    // Financial Portfolio (firm cards)
    if (currentY + 25 > pageH - margin) { doc.addPage(); currentY = margin; }

    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...cDark);
    doc.text('Financial Portfolio', margin, currentY);
    currentY += 6;

    const cardW = (colW - 8) / 2;
    let cardX = margin;
    let cardY = currentY;

    groupFirms.forEach((stmt: any, idx: number) => {
      if (idx % 2 === 0 && idx > 0) {
        cardX = margin;
        cardY += 24;
        if (cardY + 24 > pageH - margin) { doc.addPage(); cardY = margin; }
      } else if (idx % 2 !== 0) {
        cardX = margin + cardW + 8;
      }

      const firmName = stmt.customer.companyName || stmt.customer.contactName || 'Unknown Firm';
      const fc = options.firmColors?.[stmt.customer.contactId] || { hex: [100,116,139] };

      const fVisibleTxs = options.isExpanded ? stmt.transactions : stmt.transactions.slice(-12);
      const fInvoiced   = fVisibleTxs.filter((tx: any) => tx.type === 'invoice').reduce((a: number, t: any) => a + Math.abs(t.netEffect), 0);
      const fPaid       = fVisibleTxs.filter((tx: any) => tx.type === 'payment').reduce((a: number, t: any) => a + Math.abs(t.netEffect), 0);
      const fOpening    = fVisibleTxs.length > 0 ? (fVisibleTxs[0].balanceAfter - fVisibleTxs[0].netEffect) : stmt.closingBalance;
      const fClosing    = stmt.closingBalance;

      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.3);
      doc.roundedRect(cardX, cardY, cardW, 20, 2, 2, 'FD');

      doc.setFont(pdfFont, 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(...cDark);

      let truncName = firmName;
      if (safeWidth(truncName, 7.5) > cardW - 10) {
        while (truncName.length > 0 && safeWidth(truncName + '...', 7.5) > cardW - 10) {
          truncName = truncName.slice(0, -1);
        }
        truncName += '...';
      }

      doc.setFillColor(...fc.hex);
      doc.rect(cardX + 3, cardY + 4, 2, 2, 'F');
      doc.text(truncName, cardX + 7, cardY + 6);
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.2);
      doc.line(cardX + 3, cardY + 8, cardX + cardW - 3, cardY + 8);

      const mY = cardY + 11;
      doc.setFontSize(5.5);
      doc.setFont(pdfFont, 'normal');  doc.setTextColor(...cSlate); doc.text('Opening Balance', cardX + 3, mY);
      doc.setFont(pdfFont, 'normal');  doc.setTextColor(...cDark);  doc.text(pdfFmtBalance(fOpening), cardX + cardW/2 - 3, mY, { align: 'right' });
      doc.setFont(pdfFont, 'normal');  doc.setTextColor(...cSlate); doc.text('Total Paid', cardX + cardW/2 + 3, mY);
      doc.setFont(pdfFont, 'normal');  doc.setTextColor(...cGreen); doc.text(pdfFmt(fPaid), cardX + cardW - 3, mY, { align: 'right' });

      const mY2 = cardY + 16;
      doc.setFont(pdfFont, 'normal');  doc.setTextColor(...cSlate); doc.text('Total Invoiced', cardX + 3, mY2);
      doc.setFont(pdfFont, 'normal');  doc.setTextColor(...cDark);  doc.text(pdfFmt(fInvoiced), cardX + cardW/2 - 3, mY2, { align: 'right' });
      doc.setFont(pdfFont, 'bold');    doc.setTextColor(...cSlate); doc.text('Closing Balance', cardX + cardW/2 + 3, mY2);
      doc.setFont(pdfFont, 'bold');
      doc.setTextColor(
        fClosing > 0 ? cRed[0]   : fClosing < 0 ? cGreen[0] : cDark[0],
        fClosing > 0 ? cRed[1]   : fClosing < 0 ? cGreen[1] : cDark[1],
        fClosing > 0 ? cRed[2]   : fClosing < 0 ? cGreen[2] : cDark[2],
      );
      doc.text(pdfFmtBalance(fClosing), cardX + cardW - 3, mY2, { align: 'right' });
    });

    currentY = cardY + 28;
  }



  // ─── Table Headers ────────────────────────────────────────────────────────
  const tableHead = [
    isGroup
      ? ['Date', 'Firm', 'Type', 'Document & Details', 'Debit', 'Credit', 'Running Balance']
      : ['Date', 'Type', 'Details', 'Debit', 'Credit', 'Running Balance'],
  ];

  // Balance indicator — [OUT] for Receivable (Red) and [IN] for Payable/Credit (Green)
  function pdfFmtBalanceWithIndicator(balance: number) {
    if (balance > 0) return '[OUT] ' + pdfFmtBalance(balance); // Receivable by Kamna (customer owes us)
    if (balance < 0) return '[IN] '  + pdfFmtBalance(balance); // Payable by Kamna (customer has credit / we owe them)
    return pdfFmtBalance(balance);
  }

  // ─── Build Table Row Data (Reusable Helper) ───────────────────────────────
  const getMonthStr = (dateStr: string) => {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }).toUpperCase();
  };

  const buildTableRows = (
    txList: Transaction[],
    openBalVal: number,
    truncatedFlag: boolean,
    omittedFirstCount: number
  ) => {
    const finalTableRows: any[] = [];
    const monthHeaderRowIndices = new Set<number>();
    const monthHeaderMovementMap = new Map<number, number>();
    const openPres = getOpeningBalancePresentation(openBalVal);

    // Opening balance row
    const openRow = isGroup ? [
      '\u2014', '\u2014', '\u2014',
      `Opening Balance${openPres.isCredit ? ' (Advance/Credit)' : ''}`,
      '\u2014', '\u2014', pdfFmtBalanceWithIndicator(openBalVal),
    ] : [
      '\u2014', '\u2014',
      `Opening Balance${openPres.isCredit ? ' (Advance/Credit)' : ''}`,
      '\u2014', '\u2014', pdfFmtBalanceWithIndicator(openBalVal),
    ];
    finalTableRows.push(openRow);

    let currentMonth = '';

    // Precalculate monthly totals
    const monthTotalsMap = new Map<string, { debit: number; credit: number; balance: number }>();
    txList.forEach((tx: any) => {
      const txMonth = getMonthStr(tx.date);
      if (!monthTotalsMap.has(txMonth)) {
        monthTotalsMap.set(txMonth, { debit: 0, credit: 0, balance: 0 });
      }
      const current = monthTotalsMap.get(txMonth)!;
      if (tx.netEffect > 0) current.debit += Math.abs(tx.netEffect);
      else if (tx.netEffect < 0) current.credit += Math.abs(tx.netEffect);
    });

    txList.forEach((tx: any, i: number) => {
      const txMonth = getMonthStr(tx.date);

      // ── Month header row ───────────────────────────────────────────────────
      if (currentMonth !== txMonth) {
        currentMonth = txMonth;
        const totals = monthTotalsMap.get(txMonth) || { debit: 0, credit: 0, balance: 0 };
        const netMovement = calculateMonthlyNetMovement(totals.debit, totals.credit);
        const netPresentation = getMonthlyNetMovementPresentation(netMovement, { minusChar: '-' });
        const headerRowIdx = finalTableRows.length;
        monthHeaderRowIndices.add(headerRowIdx);
        monthHeaderMovementMap.set(headerRowIdx, netMovement);
        const monthLabelText =
          isEmbedded && truncatedFlag && omittedFirstCount > 0 && txMonth === getMonthStr(txList[0].date)
            ? (isBookletLayout ? `${currentMonth} (Partial)` : `${currentMonth} \u00b7 Partial Month`)
            : currentMonth;
        const mPad = isEmbedded ? { top: 0.9, bottom: 0.9, left: 2, right: 0.8 } : { top: 1.3, bottom: 1.3, left: 3, right: 1 };
        const mPadNum = isEmbedded ? { top: 0.9, bottom: 0.9 } : { top: 1.3, bottom: 1.3 };
        const mFontSize = isEmbedded && isBookletLayout ? 5.8 : 7;
        finalTableRows.push(isGroup ? [
          {
            content: monthLabelText,
            colSpan: 3,
            styles: {
              fillColor:   [241, 245, 249],
              textColor:   [26, 39, 102],
              fontStyle:   'bold',
              halign:      'left',
              fontSize:    7,
              cellPadding: { top: 1.3, bottom: 1.3, left: 3, right: 1 },
            },
          },
          {
            content: 'Month Summary',
            styles: {
              fillColor:   [241, 245, 249],
              textColor:   [100, 116, 139],
              fontStyle:   'bold',
              halign:      'left',
              fontSize:    7,
              cellPadding: { top: 1.3, bottom: 1.3, left: 1, right: 1 },
            },
          },
          { content: totals.debit > 0 ? pdfFmt(totals.debit) : '\u2014', styles: { fontStyle: 'bold', textColor: [15, 23, 42], fillColor: [241, 245, 249], fontSize: 7, cellPadding: { top: 1.3, bottom: 1.3 } } },
          { content: totals.credit > 0 ? pdfFmt(totals.credit) : '\u2014', styles: { fontStyle: 'bold', textColor: [15, 23, 42], fillColor: [241, 245, 249], fontSize: 7, cellPadding: { top: 1.3, bottom: 1.3 } } },
          { content: netPresentation.text, styles: { fontStyle: 'bold', fillColor: [241, 245, 249], fontSize: 7, cellPadding: { top: 1.3, bottom: 1.3 } } },
        ] : [
          {
            content: monthLabelText,
            colSpan: 2,
            styles: {
              fillColor:   [241, 245, 249],
              textColor:   [26, 39, 102],
              fontStyle:   'bold',
              halign:      'left',
              fontSize:    mFontSize,
              cellPadding: mPad,
            },
          },
          {
            content: 'Month Summary',
            styles: {
              fillColor:   [241, 245, 249],
              textColor:   [100, 116, 139],
              fontStyle:   'bold',
              halign:      'left',
              fontSize:    mFontSize,
              cellPadding: mPad,
            },
          },
          { content: totals.debit > 0 ? pdfFmt(totals.debit) : '\u2014', styles: { fontStyle: 'bold', textColor: [15, 23, 42], fillColor: [241, 245, 249], fontSize: mFontSize, cellPadding: mPadNum } },
          { content: totals.credit > 0 ? pdfFmt(totals.credit) : '\u2014', styles: { fontStyle: 'bold', textColor: [15, 23, 42], fillColor: [241, 245, 249], fontSize: mFontSize, cellPadding: mPadNum } },
          { content: netPresentation.text, styles: { fontStyle: 'bold', fillColor: [241, 245, 249], fontSize: mFontSize, cellPadding: mPadNum } },
        ]);
      }

    // ── Transaction type label ─────────────────────────────────────────────
    const typeLabel =
      tx.type === 'invoice'        ? 'Sales Invoice'      :
      tx.type === 'payment'        ? 'Customer Payment'   :
      tx.type === 'payment_refund' ? 'Payment Refund'     :
      tx.type === 'vendor_payment' ? 'Vendor Payment'     :
      tx.type === 'vendor_credit'  ? 'Vendor Credit Note' :
      tx.type === 'journal'        ? 'Journal'            : 'Purchase Bill';

    const displayDesc = cleanDescription(tx.description, tx.type);
    let primary = tx.referenceNumber || displayDesc;
    let secondary = primary !== displayDesc ? displayDesc : (tx.notes || '');

    // Smart description cleanup — strip redundant category words & format identifiers
    if (tx.type === 'invoice') {
      primary = tx.invoiceNumber || (displayDesc && !displayDesc.startsWith('SO-') ? displayDesc.replace(/^(?:Invoice|Bill of Supply)\s+/i, '') : '') || (tx.referenceNumber && !tx.referenceNumber.startsWith('SO-') ? tx.referenceNumber : '') || (displayDesc ? displayDesc.replace(/^(?:Invoice|Bill of Supply)\s+/i, '') : '') || 'Invoice';
      if (tx.referenceNumber && tx.referenceNumber !== primary && !tx.referenceNumber.startsWith('SO-')) {
        secondary = `Ref: ${tx.referenceNumber}`;
      } else {
        secondary = tx.notes || '';
      }
      secondary = secondary.replace(/Sales Invoice/ig, '').trim();
    } else if (tx.type === 'journal') {
      primary = tx.entryNumber || 'Journal';
      secondary = primary !== displayDesc ? displayDesc : (tx.notes || '');
    } else if (tx.type === 'payment') {
      const pmtNum = tx.paymentReference || (!tx.referenceNumber?.startsWith('PT-KT/') ? tx.referenceNumber : '') || (!tx.paymentNumber?.startsWith('PT-KT/') ? tx.paymentNumber : '');
      if (pmtNum && tx.paymentMode) {
        primary = `${pmtNum} - ${tx.paymentMode}`;
      } else if (pmtNum) {
        primary = pmtNum;
      } else if (tx.paymentMode) {
        primary = tx.paymentMode;
      } else {
        primary = displayDesc || 'Customer Payment';
      }
      secondary = tx.notes || tx.paymentDescription || (displayDesc !== primary ? displayDesc : '') || '';
      secondary = secondary
        .replace(/Bank Transfer Payment/ig, '')
        .replace(/Payment received/ig, '')
        .replace(/Customer Payment/ig, '')
        .trim();
      if (secondary === primary) secondary = '';
    } else if (tx.type === 'vendor_payment') {
      const pmtNum = tx.paymentReference || (!tx.referenceNumber?.startsWith('PT-KT/') ? tx.referenceNumber : '') || (!tx.paymentNumber?.startsWith('PT-KT/') ? tx.paymentNumber : '');
      if (pmtNum && tx.paymentMode) {
        primary = `${pmtNum} - ${tx.paymentMode}`;
      } else if (pmtNum) {
        primary = pmtNum;
      } else if (tx.paymentMode) {
        primary = tx.paymentMode;
      }
      secondary = tx.notes || tx.paymentDescription || (displayDesc !== primary ? displayDesc : '') || '';
      secondary = secondary
        .replace(/Payment made/ig, '')
        .replace(/Vendor Payment/ig, '')
        .trim();
      if (secondary === primary) secondary = '';
    } else if (tx.type === 'bill') {
      primary = tx.referenceNumber || displayDesc || 'Purchase Bill';
      secondary = primary !== displayDesc ? displayDesc : (tx.notes || '');
      secondary = secondary.replace(/Purchase Bill/ig, '').trim();
      if (secondary === primary) secondary = '';
    } else if (tx.type === 'vendor_credit') {
      primary = tx.referenceNumber || (displayDesc ? displayDesc.replace(/^Vendor Credit(?:\s*Note)?\s*-\s*/i, '') : '') || 'Vendor Credit Note';
      secondary = primary !== displayDesc ? displayDesc : (tx.notes || '');
      secondary = secondary.replace(/Vendor Credit(\s+Note)?/ig, '').trim();
      if (secondary === primary) secondary = '';
    }

    primary = primary.replace(/↗/g, '').trim();
    if (secondary) {
      secondary = secondary.replace(/↗/g, '').trim();
    }

    const descObj = {
      content:    secondary ? `${primary}\n${secondary}` : primary,
      _primary:   primary,
      _secondary: secondary,
      _type:      tx.type,
    };

    // Transaction row
    if (isGroup) {
      finalTableRows.push([
        fmtDate(tx.date),
        tx.firmName || '\u2014',
        typeLabel,
        descObj,
        (tx.debit !== undefined && tx.debit > 0) ? pdfFmt(tx.debit) : (tx.netEffect > 0 ? pdfFmt(tx.amount) : '\u2014'),
        (tx.credit !== undefined && tx.credit > 0) ? pdfFmt(tx.credit) : (tx.netEffect <= 0 ? pdfFmt(tx.amount) : '\u2014'),
        pdfFmtBalanceWithIndicator(tx.balanceAfter),
      ]);
    } else {
      finalTableRows.push([
        fmtDate(tx.date),
        typeLabel,
        descObj,
        (tx.debit !== undefined && tx.debit > 0) ? pdfFmt(tx.debit) : (tx.netEffect > 0 ? pdfFmt(tx.amount) : '\u2014'),
        (tx.credit !== undefined && tx.credit > 0) ? pdfFmt(tx.credit) : (tx.netEffect <= 0 ? pdfFmt(tx.amount) : '\u2014'),
        pdfFmtBalanceWithIndicator(tx.balanceAfter),
      ]);
    }
    });
    return { finalTableRows, monthHeaderRowIndices, monthHeaderMovementMap };
  };

  const initialRowsResult = buildTableRows(visibleTxs, openingBal, isTruncated, omittedInFirstMonth);
  let finalTableRows = initialRowsResult.finalTableRows;
  let monthHeaderRowIndices = initialRowsResult.monthHeaderRowIndices;
  let monthHeaderMovementMap = initialRowsResult.monthHeaderMovementMap;

  // ─── Header / Footer Helpers (Single Source of Truth) ───────────────────
  const renderedPages = new Set<number>();

  const drawContinuationHeader = (targetDoc: any) => {
    const hLogoW = contLogoH * (599 / 579);
    if (logo) {
      targetDoc.addImage(logo, 'PNG', margin, contLogoY, hLogoW, contLogoH);
    }

    const titleX = logo ? margin + hLogoW + 4 : margin;
    targetDoc.setFont(pdfFont, 'bold');
    targetDoc.setFontSize(9.5);
    targetDoc.setTextColor(...cDark);
    targetDoc.text('Customer Statement (Cont.)', titleX, contLogoY + 3.5);

    targetDoc.setFont(pdfFont, 'normal');
    targetDoc.setFontSize(6.5);
    targetDoc.setTextColor(...cSlate);
    targetDoc.text(
      isGroup ? 'Kamna Traders \u00b7 Consolidated Group Portfolio' : 'Kamna Traders \u00b7 Receivables Ledger',
      titleX,
      contLogoY + 6.8
    );

    const rightX = pageW - margin;
    targetDoc.setFont(pdfFont, 'bold');
    targetDoc.setFontSize(8.5);
    targetDoc.setTextColor(...cDark);
    let contName = isGroup ? 'Consolidated Portfolio' : (s.customer.contactName || 'Customer');
    const maxContW = colW * 0.44;
    if (safeWidth(contName, 8.5) > maxContW) {
      while (contName.length > 0 && safeWidth(contName + '...', 8.5) > maxContW) {
        contName = contName.slice(0, -1);
      }
      contName += '...';
    }
    targetDoc.text(contName, rightX, contLogoY + 3.5, { align: 'right' });

    targetDoc.setFont(pdfFont, 'bold');
    targetDoc.setFontSize(6.5);
    targetDoc.setTextColor(...cNavy);
    targetDoc.text(
      isEmbedded && isTruncated
        ? `Displayed: ${displayedPeriodStr}`
        : `Statement Period: ${effectivePeriod.displayPeriod}`,
      rightX,
      contLogoY + 6.8,
      { align: 'right' }
    );

    targetDoc.setDrawColor(...cNavy);
    targetDoc.setLineWidth(0.3);
    targetDoc.line(margin, contDividerY, pageW - margin, contDividerY);
  };

  const generatedAt = new Date().toLocaleString('en-IN', {
    timeZone:  'Asia/Kolkata',
    day:       'numeric',
    month:     'short',
    year:      'numeric',
    hour:      'numeric',
    minute:    '2-digit',
    hour12:    true,
  });
  const creatorName = options.generatedBy || (options.isBatchRecovery ? 'Admin' : 'Staff');

  const drawPageFooter = (targetDoc: any, pageNum: number) => {
    if (renderedPages.has(pageNum)) return;
    renderedPages.add(pageNum);

    // Reserve right ~28mm for "Page X of Y"
    const pageNumReservedW = 28;
    const maxFooterTextW = colW - pageNumReservedW;

    targetDoc.setDrawColor(...cSlate);
    targetDoc.setLineWidth(0.25);
    targetDoc.line(margin, footerY, pageW - margin, footerY);

    targetDoc.setFont(pdfFont, 'normal');
    targetDoc.setFontSize(6.5);
    targetDoc.setTextColor(...cSlate);

    const footerLine1 = `Generated By: ${creatorName}   \u00b7   Generated At: ${generatedAt} IST`;
    const footerLine2 = 'Confidential \u2014 Kamna Traders B2B   \u00b7   Authorised Signatory: ________________________';

    let textY = footerY + (isEmbedded ? 3.5 : 4.5);
    const footerStep = isEmbedded ? 3.0 : 3.5;
    for (const line of targetDoc.splitTextToSize(footerLine1, maxFooterTextW) as string[]) {
      targetDoc.text(line, margin, textY);
      textY += footerStep;
    }
    for (const line of targetDoc.splitTextToSize(footerLine2, maxFooterTextW) as string[]) {
      targetDoc.text(line, margin, textY);
      textY += footerStep;
    }
    if (isTruncated && options.isBatchRecovery) {
      targetDoc.setFontSize(isEmbedded ? 5.4 : 5.8);
      targetDoc.text(
        `Showing latest ${visibleTxs.length} transactions. Full statement available in Customer Statement module.`,
        margin,
        textY
      );
    }
  };

  // ─── Detect Orphaned Month Headers (Exact Layout Measurement Pass) ────────
  const orphanedMonthHeaderIndices = new Set<number>();
  const baseColumnStyles = isGroup ? {
    0: { cellWidth: 22, overflow: 'visible' },
    1: { cellWidth: 48, overflow: 'linebreak' },
    2: { cellWidth: 32, overflow: 'linebreak' },
    3: { cellWidth: 85, overflow: 'ellipsize' },
    4: { halign: 'right', cellWidth: 26, fontSize: 6.5, overflow: 'visible' },
    5: { halign: 'right', cellWidth: 26, fontSize: 6.5, overflow: 'visible' },
    6: { halign: 'right', cellWidth: 34, fontSize: 6.5, overflow: 'visible' },
  } : isBookletLayout ? {
    0: { cellWidth: 13.5, overflow: 'visible', fontSize: 5.7 },
    1: { cellWidth: 15.5, overflow: 'linebreak', fontSize: 5.7 },
    2: { cellWidth: Math.max(30, colW - 89), overflow: 'ellipsize', fontSize: 5.7 },
    3: { halign: 'right', cellWidth: 19, fontSize: 5.7, overflow: 'visible' },
    4: { halign: 'right', cellWidth: 19, fontSize: 5.7, overflow: 'visible' },
    5: { halign: 'right', cellWidth: 22, fontSize: 5.7, overflow: 'visible' },
  } : {
    0: { cellWidth: 16, overflow: 'visible' },
    1: { cellWidth: 20, overflow: 'linebreak' },
    2: { cellWidth: 73, overflow: 'ellipsize' },
    3: { halign: 'right', cellWidth: 24, fontSize: 6.5, overflow: 'visible' },
    4: { halign: 'right', cellWidth: 24, fontSize: 6.5, overflow: 'visible' },
    5: { halign: 'right', cellWidth: 29, fontSize: 6.5, overflow: 'visible' },
  };

  const baseTableConfig = {
    startY: currentY + (isEmbedded ? 1.5 : 3),
    head:   tableHead,
    body:   finalTableRows,
    theme:  'plain',
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    headStyles: {
      fillColor:   [255, 255, 255],
      textColor:   cDark,
      fontStyle:   'normal',
      fontSize:    isBookletLayout ? 6.0 : 7,
      cellPadding: isBookletLayout ? { top: 0.9, bottom: 1.0, left: 0.5, right: 0.5 } : { top: 1.5, bottom: 1.8, left: 1.0, right: 1.0 },
      lineWidth:   { bottom: 0.4 },
      lineColor:   [15, 23, 42],
    },
    bodyStyles: { fontSize: isBookletLayout ? 5.6 : 6.5, textColor: [51, 65, 85], font: pdfFont },
    columnStyles: baseColumnStyles,
    styles: {
      cellPadding: isBookletLayout ? { top: 0.75, bottom: 0.75, left: 0.5, right: 0.5 } : { top: 1.0, bottom: 1.0, left: 0.9, right: 0.9 },
      font:        pdfFont,
      lineWidth:   0,
      lineColor:   [226, 232, 240],
    },
    margin: { top: contContentY, left: margin, right: margin, bottom: marginBottom },
  };

  // ─── Embedded 65:35 Chart & Summary Geometry ──────────────────────────────
  const columnGap = isEmbedded && isBookletLayout ? 4 : 6;
  const chartW    = Math.floor((colW - columnGap) * 0.65);
  const summaryW  = colW - columnGap - chartW;
  const summaryTopGap = isEmbedded ? (isBookletLayout ? 3.5 : 4.5) : 6;
  const minPlotH  = isEmbedded ? (isBookletLayout ? 20 : 25) : 35.0;
  const maxPlotH  = isEmbedded ? (isBookletLayout ? 30 : 38) : 35.0;
  let adaptivePlotH = isEmbedded ? minPlotH : 35.0;

  const closingBal = Math.abs(s.closingBalance) < 0.005 ? 0 : Math.round(s.closingBalance * 100) / 100;
  const closingLabel = isEmbedded
    ? (closingBal > 0
        ? 'Amount Due'
        : closingBal < 0
          ? 'Advance Balance'
          : 'Settled Balance')
    : (closingBal > 0
        ? 'Closing Balance / Amount Due'
        : closingBal < 0
          ? 'Closing Balance / Advance Balance'
          : 'Closing Balance / Settled');

  const computeSummaryMetrics = (openBalVal: number, debitVal: number, creditVal: number) => {
    const netMov = calculateMonthlyNetMovement(debitVal, creditVal);
    const netPres = getMonthlyNetMovementPresentation(netMov, { minusChar: '-' });
    const openLbl = openBalVal < 0
      ? 'Opening Balance (Advance)'
      : openBalVal > 0
        ? 'Opening Balance (Receivable)'
        : 'Opening Balance';
    const rows: Array<{ label: string; value: string; color: [number, number, number] }> = [
      { label: openLbl, value: pdfFmtBalance(openBalVal), color: openBalVal < 0 ? cGreen : openBalVal > 0 ? cRed : cSlate },
      { label: 'Total Debit', value: pdfFmt(debitVal), color: cDark },
      { label: 'Total Credit', value: pdfFmt(creditVal), color: cDark },
      { label: 'Net Movement', value: netPres.text, color: netPres.tone === 'positive' ? cRed : netPres.tone === 'negative' ? cGreen : cSlate },
    ];
    const lblFontSize = isEmbedded && isBookletLayout ? 5.8 : 6.8;
    const clsFontSize = isEmbedded && isBookletLayout ? 6.5 : 7.5;
    const valReserve = isEmbedded && isBookletLayout ? 23 : 29;
    const maxLabelW = Math.max(16, summaryW - valReserve);
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(lblFontSize);
    const wrappedRows = rows.map((row) => ({
      ...row,
      lines: doc.splitTextToSize(row.label, maxLabelW) as string[],
    }));
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(clsFontSize);
    const wrappedClosingLines = doc.splitTextToSize(closingLabel, Math.max(16, summaryW - valReserve)) as string[];

    const summaryTitleH    = isEmbedded && isBookletLayout ? 4.2 : 4.8;
    const summarySubtitleH = isEmbedded && isBookletLayout ? 3.8 : 4.2;
    const summaryRowLineH  = isEmbedded && isBookletLayout ? 2.9 : 3.4;
    const summaryRowPad    = isEmbedded && isBookletLayout ? 2.0 : 2.6;
    const summaryRowsTotalH = wrappedRows.reduce(
      (sum, r) => sum + Math.max(1, r.lines.length) * summaryRowLineH + summaryRowPad,
      0
    );
    const summaryDividerGap = isEmbedded && isBookletLayout ? 2.2 : 3.0;
    const summaryClosingH = Math.max(1, wrappedClosingLines.length) * (isEmbedded && isBookletLayout ? 3.2 : 3.8) + 2.5;
    const summaryBlockH =
      summaryTitleH +
      summarySubtitleH +
      summaryRowsTotalH +
      summaryDividerGap +
      summaryClosingH;

    return {
      netMov,
      wrappedRows,
      wrappedClosingLines,
      summaryBlockH,
      summaryRowLineH,
      summaryRowPad,
      summaryDividerGap,
      lblFontSize,
      clsFontSize,
    };
  };

  let layoutDiagnostics: CustomerLayoutDiagnostics | undefined;

  // ─── Dynamic Single-Page Transaction Fitting (Embedded Recovery Report) ─
  if (isEmbedded && !isGroup && singlePagePerCustomer && typeof doc?.constructor === 'function') {
    const JsPdfCtor = doc.constructor;
    const probeFormat = isBookletLayout ? 'a5' : 'a4';
    const minChartH = measureTrendChartDimensions({ plotHeight: minPlotH }).totalHeight;
    let fittingIterations = 0;
    let bestCandidate: {
      txs: Transaction[];
      openBal: number;
      truncated: boolean;
      periodStr: string;
      omittedFirst: number;
      debit: number;
      credit: number;
      netMov: number;
      rows: any[];
      headerIndices: Set<number>;
      movementMap: Map<number, number>;
      summaryBlockH: number;
      probeFinalY: number;
    } | null = null;

    const maxCand = Math.min(txLimit, totalTxCount);
    for (let k = maxCand; k >= 0; k--) {
      fittingIterations += 1;
      const candTxs = k > 0 ? allUnfilteredTxs.slice(-k) : [];
      const candTruncated = totalTxCount > k;
      const candOpenBal =
        k === 0
          ? s.closingBalance
          : candTruncated
            ? (candTxs[0].balanceAfter - candTxs[0].netEffect)
            : s.openingBalance;

      const fIso = candTxs.length > 0 ? extractIsoDatePart(candTxs[0].date || candTxs[0].datetime) : null;
      const lIso = candTxs.length > 0 ? extractIsoDatePart(candTxs[candTxs.length - 1].date || candTxs[candTxs.length - 1].datetime) : null;
      const candPeriodStr =
        fIso && lIso
          ? `${formatDisplayDateIST(fIso)} \u2013 ${formatDisplayDateIST(lIso)}`
          : effectivePeriod.displayPeriod;

      const fMonthKey = fIso ? fIso.slice(0, 7) : '';
      const candOmittedFirst =
        candTruncated && fMonthKey
          ? allUnfilteredTxs
              .slice(0, Math.max(0, totalTxCount - k))
              .filter((t) => extractIsoDatePart(t.date || t.datetime)?.slice(0, 7) === fMonthKey)
              .length
          : 0;

      const candDebit = candTxs.filter(t => Number(t.netEffect) > 0).reduce((a, t) => a + Math.abs(Number(t.netEffect)), 0);
      const candCredit = candTxs.filter(t => Number(t.netEffect) < 0).reduce((a, t) => a + Math.abs(Number(t.netEffect)), 0);
      const candBuilt = buildTableRows(candTxs, candOpenBal, candTruncated, candOmittedFirst);
      const candSummary = computeSummaryMetrics(candOpenBal, candDebit, candCredit);

      const probeDoc = new jsPDF('p', 'mm', probeFormat);
      if (pdfFont === 'NotoSans' && fontRegular && fontBold) {
        try {
          probeDoc.addFileToVFS('NotoSans-Regular.ttf', fontRegular);
          probeDoc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
          probeDoc.addFileToVFS('NotoSans-Bold.ttf', fontBold);
          probeDoc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
        } catch {
          // Non-fatal
        }
      }

      autoTable(probeDoc, {
        ...baseTableConfig,
        body: candBuilt.finalTableRows,
        willDrawCell: (data: any) => {
          if (data.section === 'body' && data.column.index === 2 && data.cell.raw?._primary) {
            data.cell.text = [];
          }
        },
      });

      const probeFinalY = (probeDoc as any).lastAutoTable?.finalY ?? (currentY + 10);
      const probePages = probeDoc.getNumberOfPages();
      const minCombinedH = Math.max(minChartH, candSummary.summaryBlockH);

      if (probePages === 1 && probeFinalY + summaryTopGap + minCombinedH <= contentEndY) {
        bestCandidate = {
          txs: candTxs,
          openBal: candOpenBal,
          truncated: candTruncated,
          periodStr: candPeriodStr,
          omittedFirst: candOmittedFirst,
          debit: candDebit,
          credit: candCredit,
          netMov: candSummary.netMov,
          rows: candBuilt.finalTableRows,
          headerIndices: candBuilt.monthHeaderRowIndices,
          movementMap: candBuilt.monthHeaderMovementMap,
          summaryBlockH: candSummary.summaryBlockH,
          probeFinalY,
        };
        break;
      }
    }

    if (!bestCandidate) {
      throw new Error(
        `Single-page layout constraint failed for ${s.customer.contactName} (${isBookletLayout ? 'Booklet A5' : 'Singlet A4'}).`
      );
    }

    visibleTxs = bestCandidate.txs;
    openingBal = bestCandidate.openBal;
    isTruncated = bestCandidate.truncated;
    displayedPeriodStr = bestCandidate.periodStr;
    omittedInFirstMonth = bestCandidate.omittedFirst;
    totalDebit = bestCandidate.debit;
    totalCredit = bestCandidate.credit;
    statementNetMovement = bestCandidate.netMov;
    finalTableRows = bestCandidate.rows;
    monthHeaderRowIndices = bestCandidate.headerIndices;
    monthHeaderMovementMap = bestCandidate.movementMap;
    baseTableConfig.body = finalTableRows;

    const minCombinedH = Math.max(minChartH, bestCandidate.summaryBlockH);
    const remainingAfterMin = Math.max(0, contentEndY - (bestCandidate.probeFinalY + summaryTopGap) - minCombinedH);
    adaptivePlotH = Math.min(maxPlotH, Math.max(minPlotH, Math.round((minPlotH + remainingAfterMin * 0.55) * 10) / 10));

    const finalChartH = measureTrendChartDimensions({ plotHeight: adaptivePlotH }).totalHeight;
    const finalCombinedH = Math.max(finalChartH, bestCandidate.summaryBlockH);
    const renderedTotalH = bestCandidate.probeFinalY + summaryTopGap + finalCombinedH;

    // Draw deferred header metadata with exact fitted transaction count
    const metaY = (doc as any).__embeddedMetaY ?? (currentY - 4);
    doc.setFontSize(isBookletLayout ? 5.8 : 7);
    doc.setFont(pdfFont, 'bold');
    doc.setTextColor(...cNavy);
    if (isTruncated) {
      doc.text(
        `Transaction History: Latest ${visibleTxs.length} of ${totalTxCount} Transactions  \u00b7  Displayed: ${displayedPeriodStr}`,
        margin,
        metaY
      );
    } else {
      doc.text(`Statement Period: ${effectivePeriod.displayPeriod}`, margin, metaY);
    }

    layoutDiagnostics = {
      customerName: s.customer.contactName || 'Customer',
      format: isBookletLayout ? 'booklet' : 'singlet',
      logicalPageWidthMm: pageW,
      logicalPageHeightMm: pageH,
      availableTransactions: totalTxCount,
      maxPermittedTransactions: txLimit,
      displayedTransactions: visibleTxs.length,
      headerHeightMm: Math.round(currentY * 10) / 10,
      tableHeightMm: Math.round((bestCandidate.probeFinalY - currentY) * 10) / 10,
      chartHeightMm: Math.round(finalChartH * 10) / 10,
      summaryHeightMm: Math.round(bestCandidate.summaryBlockH * 10) / 10,
      combinedBlockHeightMm: Math.round(finalCombinedH * 10) / 10,
      footerReservationMm: Math.round((pageH - contentEndY) * 10) / 10,
      usablePageHeightMm: Math.round((contentEndY - currentY) * 10) / 10,
      totalRenderedHeightMm: Math.round(renderedTotalH * 10) / 10,
      remainingSpaceMm: Math.round(Math.max(0, contentEndY - renderedTotalH) * 10) / 10,
      fittingIterations,
      logicalPagesGenerated: 1,
    };
  } else if (monthHeaderRowIndices.size > 0 && typeof doc?.constructor === 'function') {
    try {
      const JsPdfCtor = doc.constructor;
      const orientation = isGroup ? 'landscape' : 'portrait';
      const probeDoc = new JsPdfCtor({ orientation, unit: 'mm', format: isBookletLayout ? 'a5' : 'a4' });
      const rowPageMap = new Map<number, number>();
      autoTable(probeDoc, {
        ...baseTableConfig,
        willDrawCell: (data: any) => {
          const descColIdx = isGroup ? 3 : 2;
          if (data.section === 'body' && data.column.index === descColIdx && data.cell.raw?._primary) {
            data.cell.text = [];
          }
        },
        didDrawCell: (data: any) => {
          if (data.section === 'body' && data.column.index === 0) {
            rowPageMap.set(data.row.index, data.pageNumber);
          }
        },
      });
      for (const idx of monthHeaderRowIndices) {
        const curPage = rowPageMap.get(idx);
        const nextPage = rowPageMap.get(idx + 1);
        if (curPage !== undefined && nextPage !== undefined && curPage !== nextPage) {
          orphanedMonthHeaderIndices.add(idx);
        }
      }
    } catch {
      // Non-fatal: proceed without orphan adjustment if probe constructor fails
    }
  }

  // ─── autoTable ────────────────────────────────────────────────────────────
  const rowColorsMap = new Map<number, [number, number, number] | null>();

  autoTable(doc, {
    ...baseTableConfig,

    // ── willDrawCell ─────────────────────────────────────────────────────
    willDrawCell: (data: any) => {
      const descColIdx = isGroup ? 3 : 2;
      // Suppress autoTable text for details col; we render manually in didDrawCell
      if (data.section === 'body' && data.column.index === descColIdx && data.cell.raw && data.cell.raw._primary) {
        data.cell.text = [];
      }
    },

    // ── didDrawPage ──────────────────────────────────────────────────────
    didDrawPage: (data: any) => {
      const relativePage = isEmbedded ? (data.pageNumber - startPage + 1) : data.pageNumber;
      if (relativePage > 1) {
        drawContinuationHeader(doc);
      }
      drawPageFooter(doc, data.pageNumber);
    },

    // ── didParseCell ─────────────────────────────────────────────────────
    didParseCell: (data: any) => {
      if (data.section === 'body') {
        if (orphanedMonthHeaderIndices.has(data.row.index)) {
          data.row.pageBreak = 'always';
        }

        const isFirst       = data.row.index === 0;
        const isMonthHeader = monthHeaderRowIndices.has(data.row.index);

        const invColIdx = isGroup ? 4 : 3;
        const pmtColIdx = isGroup ? 5 : 4;
        const balColIdx = isGroup ? 6 : 5;

        // ── Alternating row shading for normal transaction rows ────────
        if (!isFirst && !isMonthHeader) {
          if (!rowColorsMap.has(data.row.index)) {
            const txRowsBefore = Array.from({ length: data.row.index }, (_, idx) => idx)
              .filter(idx => idx > 0 && !monthHeaderRowIndices.has(idx)).length;
            const color: [number, number, number] | null = txRowsBefore % 2 === 1 ? [250, 250, 250] : null;
            rowColorsMap.set(data.row.index, color);
          }
          const fill = rowColorsMap.get(data.row.index);
          if (fill) {
            data.cell.styles.fillColor = fill;
          }
        }

        // ── Opening balance row: subtle blue tint ──────────────────────
        if (isFirst) {
          data.cell.styles.fillColor = [245, 250, 255];
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.textColor = [26, 39, 102];
        }

        // ── Monthly header/total rows: light grey ──────────────────────
        if (isMonthHeader) {
          data.cell.styles.fillColor = [241, 245, 249];
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.textColor = [26, 39, 102];
          data.cell.styles.fontSize  = 7;
          const descColIdx = isGroup ? 3 : 2;
          if (data.column.index === descColIdx) data.cell.styles.textColor = [100, 116, 139];
          if (data.column.index === invColIdx) data.cell.styles.textColor = [15, 23, 42];
          if (data.column.index === pmtColIdx) data.cell.styles.textColor = [15, 23, 42];
          if (data.column.index === balColIdx) {
            const netMovement = monthHeaderMovementMap.get(data.row.index) ?? 0;
            data.cell.styles.textColor =
              netMovement > 0
                ? [220, 38, 38]
                : netMovement < 0
                  ? [5, 150, 105]
                  : [100, 116, 139];
          }
        }

        // ── Group firm name bracketing ─────────────────────────────────
        if (isGroup && data.column.index === 1 && !isFirst) {
          if (data.cell.text && data.cell.text.length > 0) {
            data.cell.text[0] = `[${data.cell.text[0]}]`;
          }
          data.cell.styles.cellPadding = { top: 3.5, bottom: 3.5, left: 4.5, right: 1.5 };
          data.cell.styles.textColor   = [51, 65, 85];
        }

      // Balance column: strip [IN]/[OUT] flags, colour, tag for arrows (skip monthly summary rows)
      if (data.column.index === balColIdx && !isMonthHeader) {
        const strVal = Array.isArray(data.cell.text)
          ? data.cell.text.join('')
          : String(data.cell.text ?? '');

        const drawIndicator = true;

        if (strVal.includes('[IN]')) {
          data.cell.styles.textColor = [5, 150, 105];
          if (data.cell.raw && typeof data.cell.raw !== 'object') {
            data.cell.raw = { _content: strVal.replace('[IN] ', ''), _indicator: drawIndicator ? 'IN' : undefined };
          } else if (data.cell.raw) {
            data.cell.raw._indicator = drawIndicator ? 'IN' : undefined;
          }
          data.cell.text = [strVal.replace('[IN] ', '')];

        } else if (strVal.includes('[OUT]')) {
          data.cell.styles.textColor = [220, 38, 38];
          if (data.cell.raw && typeof data.cell.raw !== 'object') {
            data.cell.raw = { _content: strVal.replace('[OUT] ', ''), _indicator: drawIndicator ? 'OUT' : undefined };
          } else if (data.cell.raw) {
            data.cell.raw._indicator = drawIndicator ? 'OUT' : undefined;
          }
          data.cell.text = [strVal.replace('[OUT] ', '')];

        } else {
          data.cell.styles.textColor = [15, 23, 42];
        }
      }
    }
  },

  // ── didDrawCell ──────────────────────────────────────────────────────
  didDrawCell: (data: any) => {
    const descColIdx = isGroup ? 3 : 2;

    // Two-tier typography for Details column
    if (data.section === 'body' && data.column.index === descColIdx && data.cell.raw && data.cell.raw._primary) {
      const { _primary, _secondary } = data.cell.raw;
      const x = data.cell.x + data.cell.padding('left');
      const y = data.cell.y + data.cell.padding('top') + 2;

      const maxW = data.cell.width - data.cell.padding('left') - data.cell.padding('right');
      const truncateText = (txt: string, fSize: number, availW: number): string => {
        if (safeWidth(txt, fSize) <= availW) return txt;
        let temp = txt;
        while (temp.length > 0 && safeWidth(temp + '...', fSize) > availW) {
          temp = temp.slice(0, -1);
        }
        return temp + '...';
      };

      const primTrunc = truncateText(_primary, 6.5, maxW);
      doc.setFont(pdfFont, 'normal');
      doc.setFontSize(6.5);
      doc.setTextColor(15, 23, 42);
      doc.text(primTrunc, x, y);

      if (_secondary) {
        const secTrunc = truncateText(_secondary, 5.5, maxW);
        doc.setFont(pdfFont, 'normal');
        doc.setFontSize(5.5);
        doc.setTextColor(100, 116, 139);
        doc.text(secTrunc, x, y + 3.5);
      }
    }

    // Balance directional arrows
    const balColIdx = isGroup ? 6 : 5;
    if (data.section === 'body' && data.column.index === balColIdx && data.cell.raw && data.cell.raw._indicator) {
      const ind = data.cell.raw._indicator as string | undefined;
      if (!ind) return;

      const cx = data.cell.x + 1.8;
      const cy = data.cell.y + data.cell.height / 2;

      doc.setLineWidth(0.25);
      if (ind === 'OUT') {
        // Down-left corner arrow — Receivable (Red)
        doc.setDrawColor(220, 38, 38);
        doc.line(cx + 1.4, cy - 0.8, cx,       cy + 0.6);
        doc.line(cx,       cy + 0.6, cx + 1.1,  cy + 0.6);
        doc.line(cx,       cy + 0.6, cx,        cy - 0.6);
      } else if (ind === 'IN') {
        // Up-right corner arrow — Payable/Credit (Green)
        doc.setDrawColor(5, 150, 105);
        doc.line(cx,       cy + 0.6, cx + 1.4, cy - 0.8);
        doc.line(cx + 1.4, cy - 0.8, cx + 0.3, cy - 0.8);
        doc.line(cx + 1.4, cy - 0.8, cx + 1.4, cy + 0.4);
      }
    }
  },
  });

  // ─── Statement Financial Summary (Non-Breakable 65:35 Block) ───────────
  const finalTableY = doc.lastAutoTable?.finalY ?? currentY + 3;
  const summaryMetrics = computeSummaryMetrics(openingBal, totalDebit, totalCredit);

  const fullChartTxs = (options.fullTransactions || allUnfilteredTxs).filter(
    (t) => !isNettingTransaction(t)
  );
  const chartDataset = buildRollingFiveMonthChartData({
    fullOpeningBalance: options.fullOpeningBalance ?? s.openingBalance,
    fullStatementStartDate: options.fullStatementStartDate ?? (s as any).statementStartDate,
    fullTransactions: fullChartTxs,
    isTruncated: isEmbedded ? false : isTruncated,
    asOfDate: options.chartAsOfDate,
    includeLeadingInactiveMonths: showAllFiveMonths,
  });

  const chartDims = measureTrendChartDimensions({ plotHeight: adaptivePlotH });
  const combinedBlockH = Math.max(chartDims.totalHeight, summaryMetrics.summaryBlockH);

  let summaryStartY = finalTableY + summaryTopGap;
  if (!singlePagePerCustomer && summaryStartY + combinedBlockH > contentEndY) {
    doc.addPage();
    const newPageNum = doc.internal.getNumberOfPages();
    drawContinuationHeader(doc);
    drawPageFooter(doc, newPageNum);
    summaryStartY = contContentY + 2;
  }

  const chartX    = margin;
  const summaryX  = margin + chartW + columnGap;
  const summaryTopY = summaryStartY;
  const valX      = pageW - margin - 1.0;
  const lblX      = summaryX + (isEmbedded && isBookletLayout ? 1.0 : 1.5);

  // Left 65%: Rolling 5-Month Adaptive Financial Trend Chart
  renderMonthlyTrendChart(doc, {
    x: chartX,
    y: summaryStartY,
    width: chartW,
    pdfFont,
    points: chartDataset.points,
    subtitle: chartDataset.period.subtitle,
    unavailableReason: chartDataset.status === 'unavailable' ? chartDataset.reason : undefined,
    hasTransactions: chartDataset.hasTransactions,
    plotHeight: adaptivePlotH,
  });

  // Right 35%: Statement Summary (independent selected period)
  doc.setDrawColor(...cNavy);
  doc.setLineWidth(0.4);
  doc.line(summaryX, summaryTopY, pageW - margin, summaryTopY);

  let sy = summaryTopY + (isEmbedded && isBookletLayout ? 3.6 : 4.2);
  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(isEmbedded && isBookletLayout ? 7.0 : 8.0);
  doc.setTextColor(...cNavy);
  doc.text('STATEMENT SUMMARY', lblX, sy);

  sy += isEmbedded && isBookletLayout ? 2.9 : 3.4;
  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(isEmbedded && isBookletLayout ? 5.4 : 6.2);
  doc.setTextColor(...cSlate);
  doc.text(
    isEmbedded && isTruncated
      ? (isBookletLayout
          ? `Latest ${visibleTxs.length} Txs (${displayedPeriodStr})`
          : `Summary of Latest ${visibleTxs.length} Transactions (${displayedPeriodStr})`)
      : effectivePeriod.displayPeriod,
    lblX,
    sy
  );
  sy += isEmbedded && isBookletLayout ? 3.4 : 4.2;

  for (const row of summaryMetrics.wrappedRows) {
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(summaryMetrics.lblFontSize);
    doc.setTextColor(...cSlate);
    row.lines.forEach((line: string, lineIdx: number) => {
      doc.text(line, lblX, sy + lineIdx * summaryMetrics.summaryRowLineH);
    });

    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(isEmbedded && isBookletLayout ? 6.2 : 7.2);
    doc.setTextColor(...row.color);
    doc.text(row.value, valX, sy, { align: 'right' });

    sy += Math.max(1, row.lines.length) * summaryMetrics.summaryRowLineH + summaryMetrics.summaryRowPad;
  }

  // Subtle separator before Closing Balance
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.line(summaryX, sy, pageW - margin, sy);
  sy += summaryMetrics.summaryDividerGap + 1.2;

  // Prominent Closing Balance / Amount Due row
  const closingColor: [number, number, number] =
    closingBal > 0 ? cRed : closingBal < 0 ? cGreen : cSlate;

  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(summaryMetrics.clsFontSize);
  doc.setTextColor(...cDark);
  summaryMetrics.wrappedClosingLines.forEach((line: string, lineIdx: number) => {
    doc.text(line, lblX, sy + lineIdx * (isEmbedded && isBookletLayout ? 3.2 : 3.8));
  });

  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(isEmbedded && isBookletLayout ? 7.6 : 9.0);
  doc.setTextColor(...closingColor);
  doc.text(pdfFmtBalance(closingBal), valX, sy, { align: 'right' });

  // ─── Global Page Numbering & Safety Pass ─────────────────────────────────
  const endPage: number = doc.internal.getNumberOfPages();
  if (isEmbedded) {
    for (let i = startPage; i <= endPage; i++) {
      doc.setPage(i);
      if (i > startPage && !renderedPages.has(i)) {
        drawContinuationHeader(doc);
      }
      if (!renderedPages.has(i)) {
        drawPageFooter(doc, i);
      }
    }
    if (layoutDiagnostics) {
      layoutDiagnostics.logicalPagesGenerated = endPage - startPage + 1;
    }
    return { startPage, endPage, diagnostics: layoutDiagnostics };
  }

  for (let i = 1; i <= endPage; i++) {
    doc.setPage(i);
    if (i > 1 && !renderedPages.has(i)) {
      drawContinuationHeader(doc);
    }
    if (!renderedPages.has(i)) {
      drawPageFooter(doc, i);
    }
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(...cSlate);
    doc.text(`Page ${i} of ${endPage}`, pageW - margin, pageH - margin - 2, { align: 'right' });
  }
  return { startPage, endPage, diagnostics: layoutDiagnostics };
}
