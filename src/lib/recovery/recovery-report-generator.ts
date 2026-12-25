import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  getCachedAssets,
  pdfFmt,
  renderStatementToPdf,
  type Statement,
} from '../zoho/pdf-statement-renderer';
import { formatChartCompactINR } from '../zoho/statement-trend-chart';
import {
  buildPortfolioExposureBars,
  buildPortfolioHealthDistribution,
  buildPortfolioRecoveryFilename,
  classifyAccountStatus,
  computePortfolioRecoveryKpis,
  MAX_RECOVERY_REPORT_TRANSACTIONS,
  type CustomerLayoutDiagnostics,
  type CustomerStatementPageRange,
  type PortfolioCustomerEntry,
  type PortfolioExposureBar,
  type PortfolioHealthDistribution,
  type PortfolioPageOwnership,
  type PortfolioRecoveryKpis,
  type RecoveryReportFormat,
} from './portfolio-recovery-metrics';
import { imposePdfAsBooklet } from './booklet-imposition';
import {
  generatePrintingInstructionsPdf,
  packageManualDuplexZip,
  splitBookletForManualDuplex,
} from './manual-duplex-packager';

export interface BatchRecoveryCustomerInput {
  customerId: string;
  customerName: string;
  totalOutstanding: number;
  invoiceCount?: number;
  oldestDue?: number;
  invoices: Array<{
    invoiceNumber?: string;
    invoiceDate?: string;
    dueDate?: string;
    total?: number;
    balance?: number;
    daysOverdue?: number;
    ageDays?: number;
    pending?: number;
    pendingRelease?: boolean;
    task?: unknown;
    inv?: unknown;
  }>;
}

export interface BatchPdfProgress {
  stage?:
    | 'fetching'
    | 'rendering'
    | 'finalizing'
    | 'booklet-imposition'
    | 'preparing-front'
    | 'preparing-back'
    | 'generating-instructions'
    | 'packaging';
  current: number;
  total: number;
  customerName?: string;
  failures: string[];
}

export interface GenerateRecoveryReportOptions {
  refreshedBy?: string;
  onProgress?: (progress: BatchPdfProgress) => void;
  onComplete?: () => void;
  /** Report layout & imposition format ('singlet' A4 portrait or 'booklet' A4 landscape imposed) */
  format?: RecoveryReportFormat;
  /** Maximum ledger transactions per embedded customer statement (default: 20) */
  transactionLimit?: number;
  /** Maximum customers in Customer Outstanding Exposure chart (default: 5) */
  exposureCustomerLimit?: number;
  /** Optional override for tests/offline rendering to avoid HTTP calls */
  statementFetcher?: (customerId: string) => Promise<Statement | null>;
  /** Optional fixed timestamp for deterministic filenames/headers in tests */
  now?: Date;
}

export interface GeneratedPortfolioReportResult {
  doc: jsPDF;
  pdfBytes: Uint8Array;
  filename: string;
  format: RecoveryReportFormat;
  ownership: PortfolioPageOwnership[];
  pageRanges: CustomerStatementPageRange[];
  kpis: PortfolioRecoveryKpis;
  diagnostics: CustomerLayoutDiagnostics[];
  bookletMeta?: {
    logicalPages: number;
    paddedPages: number;
    physicalSheets: number;
  };
  manualDuplexMeta?: {
    logicalPages: number;
    paddedPages: number;
    physicalSheets: number;
    frontPages: number;
    backPages: number;
    frontPageIndices: number[];
    backPageIndices: number[];
    frontBytes: Uint8Array;
    backBytes: Uint8Array;
    instructionsBytes: Uint8Array;
  };
}

interface IndexCellBox {
  pageNumber: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fillColor: [number, number, number];
}

interface LayoutDims {
  pageW: number;
  pageH: number;
  marginX: number;
  contentW: number;
  footerY: number;
  isBooklet: boolean;
}

function getLayoutDims(isBooklet: boolean): LayoutDims {
  const pageW = isBooklet ? 148.5 : 210;
  const pageH = isBooklet ? 210 : 297;
  const marginX = isBooklet ? 8 : 14;
  return {
    pageW,
    pageH,
    marginX,
    contentW: pageW - marginX * 2,
    footerY: pageH - 10,
    isBooklet,
  };
}

const COLORS = {
  navy: [30, 58, 138] as [number, number, number],
  slate900: [15, 23, 42] as [number, number, number],
  slate700: [51, 65, 85] as [number, number, number],
  slate500: [100, 116, 139] as [number, number, number],
  slate300: [203, 213, 225] as [number, number, number],
  slate200: [226, 232, 240] as [number, number, number],
  slate50: [248, 250, 252] as [number, number, number],
  rose: [225, 29, 72] as [number, number, number],
  emerald: [5, 150, 105] as [number, number, number],
  amber: [180, 83, 9] as [number, number, number],
  slate400: [148, 163, 184] as [number, number, number],
  white: [255, 255, 255] as [number, number, number],
};

function applyFonts(
  doc: jsPDF,
  assets: { fontRegular: string | null; fontBold: string | null }
) {
  let hasCustomFont = false;
  if (assets.fontRegular && assets.fontBold) {
    try {
      doc.addFileToVFS('NotoSans-Regular.ttf', assets.fontRegular);
      doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
      doc.addFileToVFS('NotoSans-Bold.ttf', assets.fontBold);
      doc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
      doc.setFont('NotoSans', 'normal');
      hasCustomFont = true;
    } catch {
      hasCustomFont = false;
    }
  }
  return hasCustomFont ? 'NotoSans' : 'helvetica';
}

function formatSignedINR(amount: number): string {
  const rounded = Math.round(Number(amount || 0) * 100) / 100;
  if (Math.abs(rounded) < 0.005 || Object.is(rounded, -0)) {
    return '₹0.00';
  }
  if (rounded < 0) {
    return `−${pdfFmt(Math.abs(rounded))}`;
  }
  return pdfFmt(rounded);
}

function truncateText(text: string, maxChars: number): string {
  const clean = (text || '').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

function formatIstDateTime(now: Date): { dateStr: string; dateTimeStr: string } {
  const dateStr = now.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const dateTimeStr = now.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return { dateStr, dateTimeStr: `${dateTimeStr} IST` };
}

async function defaultStatementFetcher(customerId: string): Promise<Statement | null> {
  try {
    const res = await fetch(
      `/api/admin/customer-statement/statement?customerId=${encodeURIComponent(customerId)}`
    );
    if (!res.ok) return null;
    const json = await res.json();
    if (json?.success && json.data) {
      return json.data as Statement;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchStatementsWithConcurrency(
  customers: BatchRecoveryCustomerInput[],
  fetcher: (customerId: string) => Promise<Statement | null>,
  onProgress?: (progress: BatchPdfProgress) => void,
  concurrency = 3
): Promise<Map<string, Statement | null>> {
  const results = new Map<string, Statement | null>();
  let completed = 0;
  let nextIndex = 0;

  const failures: string[] = [];
  async function worker() {
    while (nextIndex < customers.length) {
      const idx = nextIndex++;
      const c = customers[idx];
      onProgress?.({
        stage: 'fetching',
        current: completed + 1,
        total: customers.length,
        customerName: c.customerName,
        failures: [...failures],
      });
      const stmt = await fetcher(c.customerId);
      if (!stmt) failures.push(c.customerName);
      results.set(c.customerId, stmt);
      completed += 1;
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, customers.length)) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

function drawOverviewHeader(
  doc: jsPDF,
  font: string,
  assets: { logo: string | null },
  dateStr: string,
  dateTimeStr: string,
  dims: LayoutDims,
  isContinuation = false
): number {
  let textStartX = dims.marginX;
  if (assets.logo) {
    try {
      const logoSize = dims.isBooklet ? (isContinuation ? 6.5 : 8.5) : (isContinuation ? 8 : 11);
      doc.addImage(assets.logo, 'PNG', dims.marginX, 10, logoSize, logoSize);
      textStartX = dims.marginX + logoSize + 3;
    } catch {
      // Ignore logo render failure
    }
  }

  doc.setFont(font, 'bold');
  doc.setFontSize(dims.isBooklet ? (isContinuation ? 10 : 12) : (isContinuation ? 12 : 15));
  doc.setTextColor(...COLORS.slate900);
  doc.text(
    isContinuation ? 'Portfolio Recovery Report — Index (Cont.)' : 'Portfolio Recovery Report',
    textStartX,
    isContinuation ? 14.5 : 15
  );

  doc.setFont(font, 'normal');
  doc.setFontSize(dims.isBooklet ? 6.5 : 8);
  doc.setTextColor(...COLORS.slate500);
  doc.text(
    'Kamna Traders — Receivables & Recovery Exposure Summary',
    textStartX,
    isContinuation ? 18 : 19.5
  );

  doc.setFont(font, 'bold');
  doc.setFontSize(dims.isBooklet ? 6.8 : 8);
  doc.setTextColor(...COLORS.slate700);
  doc.text(`Report Date: ${dateStr}`, dims.pageW - dims.marginX, 14.5, { align: 'right' });

  doc.setFont(font, 'normal');
  doc.setFontSize(dims.isBooklet ? 6.2 : 7.5);
  doc.setTextColor(...COLORS.slate500);
  doc.text(`Generated: ${dateTimeStr}`, dims.pageW - dims.marginX, 18.5, { align: 'right' });

  const lineY = isContinuation ? 21.5 : 23.5;
  doc.setDrawColor(...COLORS.navy);
  doc.setLineWidth(0.5);
  doc.line(dims.marginX, lineY, dims.pageW - dims.marginX, lineY);

  return lineY + 4;
}

function drawKpiGrid(
  doc: jsPDF,
  font: string,
  kpis: PortfolioRecoveryKpis,
  startY: number,
  dims: LayoutDims
): number {
  const gapX = dims.isBooklet ? 2.5 : 3.5;
  const gapY = dims.isBooklet ? 2.2 : 3;
  const cardW = (dims.contentW - gapX * 2) / 3;
  const cardH = dims.isBooklet ? 13.5 : 15.0;

  const cards: Array<{
    label: string;
    value: string;
    subtext: string;
    color: [number, number, number];
  }> = [
    {
      label: 'TOTAL RECEIVABLE',
      value: pdfFmt(kpis.totalReceivable),
      subtext: `${kpis.accountsWithDues} ${kpis.accountsWithDues === 1 ? 'account' : 'accounts'} with dues`,
      color: COLORS.rose,
    },
    {
      label: 'CUSTOMER ADVANCES',
      value: pdfFmt(kpis.totalAdvances),
      subtext: dims.isBooklet ? 'Advance balances' : 'Credit / advance balances',
      color: COLORS.emerald,
    },
    {
      label: 'NET RECEIVABLE',
      value: formatSignedINR(kpis.netReceivable),
      subtext: dims.isBooklet ? 'Receivable − Advances' : 'Receivable minus advances',
      color: COLORS.navy,
    },
    {
      label: 'RECOVERY ACCOUNTS',
      value: String(kpis.recoveryAccounts),
      subtext: dims.isBooklet ? 'Accounts in report' : 'Total accounts in report',
      color: COLORS.slate900,
    },
    {
      label: 'ACCOUNTS WITH DUES',
      value: String(kpis.accountsWithDues),
      subtext: dims.isBooklet ? 'Positive balance' : 'Positive closing balance',
      color: COLORS.slate900,
    },
    {
      label: 'FLAGGED RECOVERY INVOICES',
      value: String(kpis.flaggedRecoveryInvoices),
      subtext: dims.isBooklet ? 'Flagged invoices' : 'Recovery-eligible invoices',
      color: COLORS.amber,
    },
    {
      label: 'AVERAGE RECEIVABLE',
      value: pdfFmt(kpis.averageReceivable),
      subtext: 'Per account with dues',
      color: COLORS.slate900,
    },
    {
      label: 'HIGHEST EXPOSURE',
      value: pdfFmt(kpis.highestExposure),
      subtext:
        kpis.highestExposure > 0
          ? `${kpis.highestExposureCustomer} (${kpis.highestExposurePercentage.toFixed(1)}%)`
          : 'No positive exposure',
      color: kpis.highestExposure > 0 ? COLORS.rose : COLORS.slate500,
    },
    {
      label: 'OLDEST OVERDUE',
      value: `${kpis.oldestOverdueDays} Days`,
      subtext: dims.isBooklet ? 'Flagged invoices' : 'Across flagged invoices',
      color: kpis.oldestOverdueDays > 0 ? COLORS.rose : COLORS.slate700,
    },
  ];

  cards.forEach((card, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const x = dims.marginX + col * (cardW + gapX);
    const y = startY + row * (cardH + gapY);

    doc.setFillColor(...COLORS.slate50);
    doc.setDrawColor(...COLORS.slate200);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, y, cardW, cardH, 1.5, 1.5, 'FD');

    doc.setFont(font, 'bold');
    doc.setFontSize(dims.isBooklet ? 5.3 : 6.5);
    doc.setTextColor(...COLORS.slate500);
    doc.text(card.label, x + 2.5, y + (dims.isBooklet ? 3.5 : 4.2));

    doc.setFont(font, 'bold');
    doc.setFontSize(dims.isBooklet ? 8.2 : 10.5);
    doc.setTextColor(...card.color);
    doc.text(card.value, x + 2.5, y + (dims.isBooklet ? 7.8 : 9.4));

    doc.setFont(font, 'normal');
    doc.setFontSize(dims.isBooklet ? 5.1 : 6.2);
    doc.setTextColor(...COLORS.slate500);
    const subLines = (doc.splitTextToSize(card.subtext, cardW - 5) as string[]).slice(0, 2);
    subLines.forEach((line, li) => {
      doc.text(line, x + 2.5, y + (dims.isBooklet ? 10.6 : 12.2) + li * 2.2);
    });
  });

  return startY + 3 * cardH + 2 * gapY + (dims.isBooklet ? 3.5 : 5);
}

/**
 * Draws a vector donut segment using polygon approximation in jsPDF.
 */
function drawDonutArcSegment(
  doc: jsPDF,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startDeg: number,
  endDeg: number,
  color: [number, number, number]
) {
  const sweep = endDeg - startDeg;
  if (sweep <= 0.1) return;
  const steps = Math.max(12, Math.ceil(sweep / 4));
  const points: Array<[number, number]> = [];

  for (let i = 0; i <= steps; i++) {
    const rad = ((startDeg + (sweep * i) / steps) * Math.PI) / 180;
    points.push([cx + outerR * Math.cos(rad), cy + outerR * Math.sin(rad)]);
  }
  for (let i = steps; i >= 0; i--) {
    const rad = ((startDeg + (sweep * i) / steps) * Math.PI) / 180;
    points.push([cx + innerR * Math.cos(rad), cy + innerR * Math.sin(rad)]);
  }

  doc.setFillColor(...color);
  doc.setDrawColor(...COLORS.white);
  doc.setLineWidth(0.3);

  // Build relative moves for jsPDF lines()
  const startX = points[0][0];
  const startY = points[0][1];
  const vectors: Array<[number, number]> = [];
  for (let i = 1; i < points.length; i++) {
    vectors.push([points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]]);
  }
  doc.lines(vectors, startX, startY, [1, 1], 'FD', true);
}

function drawOverviewCharts(
  doc: jsPDF,
  font: string,
  exposureBars: PortfolioExposureBar[],
  totalReceivable: number,
  healthDist: PortfolioHealthDistribution,
  startY: number,
  dims: LayoutDims
): number {
  const gap = dims.isBooklet ? 3.5 : 5;
  const leftW = dims.isBooklet ? dims.contentW : (dims.contentW - gap) * 0.65;
  const rightW = dims.isBooklet ? dims.contentW : dims.contentW - gap - leftW;
  const rightX = dims.isBooklet ? dims.marginX : dims.marginX + leftW + gap;
  const labelColW = dims.isBooklet ? 44 : 44;
  const valueColW = dims.isBooklet ? 23 : 25;

  doc.setFont(font, 'bold');
  doc.setFontSize(dims.isBooklet ? 5.8 : 6.5);
  const preparedBars = exposureBars.map((bar) => {
    const lines = (doc.splitTextToSize(bar.customerName, labelColW - 2) as string[]).slice(0, 2);
    const rowH = Math.max(dims.isBooklet ? 4.8 : 5.4, lines.length * 2.8 + 1.8);
    return { bar, lines, rowH };
  });

  const totalBarsH = preparedBars.reduce((sum, b) => sum + b.rowH, 0);
  const exposurePanelH = Math.max(dims.isBooklet ? 25 : 30, 14 + totalBarsH + 2);
  const healthPanelH = dims.isBooklet ? 30 : Math.max(44, exposurePanelH);
  const leftPanelH = dims.isBooklet ? exposurePanelH : Math.max(exposurePanelH, healthPanelH);
  const rightY = dims.isBooklet ? startY + leftPanelH + 3.5 : startY;
  const rightPanelH = dims.isBooklet ? healthPanelH : leftPanelH;

  // Left/Top panel: CUSTOMER OUTSTANDING EXPOSURE (Top 5)
  doc.setFillColor(...COLORS.white);
  doc.setDrawColor(...COLORS.slate200);
  doc.setLineWidth(0.25);
  doc.roundedRect(dims.marginX, startY, leftW, leftPanelH, 1.5, 1.5, 'FD');

  doc.setFont(font, 'bold');
  doc.setFontSize(dims.isBooklet ? 7 : 7.5);
  doc.setTextColor(...COLORS.navy);
  doc.text('CUSTOMER OUTSTANDING EXPOSURE', dims.marginX + 3.5, startY + 4.8);

  doc.setFont(font, 'normal');
  doc.setFontSize(dims.isBooklet ? 5.8 : 6.5);
  doc.setTextColor(...COLORS.slate500);
  doc.text('Top 5 customers by ledger balance · Share of total receivables', dims.marginX + 3.5, startY + 8.2);

  if (exposureBars.length === 0 || totalReceivable <= 0) {
    doc.setFont(font, 'normal');
    doc.setFontSize(dims.isBooklet ? 7 : 8);
    doc.setTextColor(...COLORS.slate500);
    doc.text('No positive receivable exposure across accounts.', dims.marginX + 3.5, startY + 18);
  } else {
    const maxVal = Math.max(...exposureBars.map((b) => b.amount), 1);
    const barAreaX = dims.marginX + 3.5 + labelColW;
    const barAreaW = Math.max(20, leftW - 7 - labelColW - valueColW);
    let ry = startY + 12.2;

    preparedBars.forEach(({ bar, lines, rowH }) => {
      const pctStr = bar.percentage.toFixed(bar.percentage >= 10 || bar.percentage === 0 ? 0 : 1);

      doc.setFont(font, 'bold');
      doc.setFontSize(dims.isBooklet ? 5.8 : 6.5);
      doc.setTextColor(...COLORS.slate700);
      lines.forEach((line, li) => {
        doc.text(line, dims.marginX + 3.5, ry + 2.4 + li * 2.7);
      });

      doc.setFillColor(...COLORS.slate50);
      doc.rect(barAreaX, ry + 0.3, barAreaW, 2.8, 'F');

      const fillW = Math.max(1.5, (bar.amount / maxVal) * barAreaW);
      doc.setFillColor(...COLORS.rose);
      doc.rect(barAreaX, ry + 0.3, fillW, 2.8, 'F');

      doc.setFont(font, 'bold');
      doc.setFontSize(dims.isBooklet ? 5.8 : 6.5);
      doc.setTextColor(...COLORS.slate900);
      doc.text(
        `${formatChartCompactINR(bar.amount)} (${pctStr}%)`,
        dims.marginX + leftW - 3.5,
        ry + 2.4,
        { align: 'right' }
      );
      ry += rowH;
    });
  }

  // Right/Bottom panel: ACCOUNT HEALTH DISTRIBUTION (Vector Donut)
  doc.setFillColor(...COLORS.white);
  doc.setDrawColor(...COLORS.slate200);
  doc.setLineWidth(0.25);
  doc.roundedRect(rightX, rightY, rightW, rightPanelH, 1.5, 1.5, 'FD');

  doc.setFont(font, 'bold');
  doc.setFontSize(dims.isBooklet ? 7 : 7.5);
  doc.setTextColor(...COLORS.navy);
  doc.text('ACCOUNT HEALTH', rightX + 3.5, rightY + 4.8);

  doc.setFont(font, 'normal');
  doc.setFontSize(dims.isBooklet ? 5.8 : 6.5);
  doc.setTextColor(...COLORS.slate500);
  doc.text('By closing ledger status', rightX + 3.5, rightY + 8.2);

  const cx = rightX + rightW * (dims.isBooklet ? 0.22 : 0.28);
  const cy = rightY + (dims.isBooklet ? 20.5 : 26.5);
  const outerR = dims.isBooklet ? 9 : 11.5;
  const innerR = dims.isBooklet ? 5.2 : 6.8;

  const sliceColors: Record<string, [number, number, number]> = {
    Receivable: COLORS.rose,
    Advance: COLORS.emerald,
    Settled: COLORS.slate400,
  };

  if (healthDist.total === 0) {
    doc.setFillColor(...COLORS.slate200);
    doc.circle(cx, cy, outerR, 'F');
    doc.setFillColor(...COLORS.white);
    doc.circle(cx, cy, innerR, 'F');
  } else {
    let currentAngle = -90;
    for (const slice of healthDist.slices) {
      if (slice.count <= 0) continue;
      const sweep = (slice.count / healthDist.total) * 360;
      if (sweep >= 359.5) {
        drawDonutArcSegment(doc, cx, cy, outerR, innerR, -90, 90, sliceColors[slice.status]);
        drawDonutArcSegment(doc, cx, cy, outerR, innerR, 90, 270, sliceColors[slice.status]);
      } else {
        drawDonutArcSegment(
          doc,
          cx,
          cy,
          outerR,
          innerR,
          currentAngle,
          currentAngle + sweep,
          sliceColors[slice.status]
        );
      }
      currentAngle += sweep;
    }
  }

  doc.setFont(font, 'bold');
  doc.setFontSize(dims.isBooklet ? 8.5 : 10);
  doc.setTextColor(...COLORS.slate900);
  doc.text(String(healthDist.total), cx, cy + 0.8, { align: 'center' });
  doc.setFont(font, 'normal');
  doc.setFontSize(dims.isBooklet ? 4.8 : 5.5);
  doc.setTextColor(...COLORS.slate500);
  doc.text('ACCOUNTS', cx, cy + (dims.isBooklet ? 3.2 : 3.8), { align: 'center' });

  if (dims.isBooklet) {
    // Horizontal compact legend on A5
    let legX = rightX + rightW * 0.44;
    const legY = rightY + 19;
    for (const slice of healthDist.slices) {
      doc.setFillColor(...sliceColors[slice.status]);
      doc.rect(legX, legY - 2, 2.2, 2.2, 'F');
      doc.setFont(font, 'bold');
      doc.setFontSize(6);
      doc.setTextColor(...COLORS.slate700);
      doc.text(slice.status, legX + 3.2, legY);
      doc.setFont(font, 'normal');
      doc.setFontSize(5.8);
      doc.setTextColor(...COLORS.slate500);
      doc.text(`${slice.count} (${slice.percentage}%)`, legX + 3.2, legY + 3);
      legX += 24;
    }
  } else {
    const legX = rightX + rightW * 0.54;
    let legY = rightY + 18.5;
    for (const slice of healthDist.slices) {
      doc.setFillColor(...sliceColors[slice.status]);
      doc.rect(legX, legY - 2.2, 2.5, 2.5, 'F');
      doc.setFont(font, 'bold');
      doc.setFontSize(6.8);
      doc.setTextColor(...COLORS.slate700);
      doc.text(slice.status, legX + 4, legY);
      doc.setFont(font, 'normal');
      doc.setFontSize(6.5);
      doc.setTextColor(...COLORS.slate500);
      doc.text(`${slice.count} (${slice.percentage}%)`, legX + 4, legY + 3.2);
      legY += 8.2;
    }
  }

  return rightY + rightPanelH + (dims.isBooklet ? 3.5 : 5);
}

function drawPortfolioFooter(
  doc: jsPDF,
  font: string,
  generatedBy: string,
  dateTimeStr: string,
  dims: LayoutDims
) {
  doc.setDrawColor(...COLORS.slate200);
  doc.setLineWidth(0.25);
  doc.line(dims.marginX, dims.pageH - 15, dims.pageW - dims.marginX, dims.pageH - 15);

  doc.setFont(font, 'normal');
  doc.setFontSize(dims.isBooklet ? 6 : 7);
  doc.setTextColor(...COLORS.slate500);
  doc.text(`Generated By: ${generatedBy}`, dims.marginX, dims.footerY - 2.5);
  doc.text(`Generated At: ${dateTimeStr}`, dims.marginX + (dims.isBooklet ? 42 : 62), dims.footerY - 2.5);
  doc.text(
    'Confidential — Internal Receivables & Recovery Report',
    dims.marginX,
    dims.footerY + 1.2
  );
}

export async function generatePortfolioRecoveryPdfDoc(
  customers: BatchRecoveryCustomerInput[],
  options?: GenerateRecoveryReportOptions
): Promise<GeneratedPortfolioReportResult> {
  const now = options?.now ?? new Date();
  const { dateStr, dateTimeStr } = formatIstDateTime(now);
  const generatedBy = options?.refreshedBy || 'Admin';
  const fetcher = options?.statementFetcher ?? defaultStatementFetcher;

  // Deduplicate customers by customerId while preserving order
  const uniqueCustomers: BatchRecoveryCustomerInput[] = [];
  const seenIds = new Set<string>();
  for (const c of customers) {
    if (!seenIds.has(c.customerId)) {
      seenIds.add(c.customerId);
      uniqueCustomers.push(c);
    }
  }

  const [assets, statementMap] = await Promise.all([
    getCachedAssets(),
    fetchStatementsWithConcurrency(uniqueCustomers, fetcher, options?.onProgress, 3),
  ]);

  let hasIncompleteStatements = false;
  const entries: PortfolioCustomerEntry[] = uniqueCustomers.map((c) => {
    const stmt = statementMap.get(c.customerId) ?? null;
    if (!stmt) hasIncompleteStatements = true;
    const flaggedCount = c.invoiceCount ?? c.invoices.length;
    const oldestDue =
      c.oldestDue ??
      c.invoices.reduce((max, inv) => {
        const nested =
          inv.inv && typeof inv.inv === 'object' && 'overdueDays' in inv.inv
            ? Number((inv.inv as { overdueDays?: unknown }).overdueDays ?? 0)
            : 0;
        return Math.max(max, Number(inv.daysOverdue ?? inv.ageDays ?? nested ?? 0));
      }, 0);

    return {
      customerId: c.customerId,
      customerName: c.customerName,
      closingBalance: stmt ? stmt.closingBalance : Number(c.totalOutstanding || 0),
      flaggedInvoiceCount: flaggedCount,
      oldestOverdueDays: oldestDue,
      hasAuthoritativeBalance: Boolean(stmt),
    };
  });

  const format: RecoveryReportFormat = options?.format ?? 'singlet';
  const transactionLimit = Math.max(1, options?.transactionLimit ?? MAX_RECOVERY_REPORT_TRANSACTIONS);
  const exposureCustomerLimit = Math.max(1, options?.exposureCustomerLimit ?? 5);
  const dims = getLayoutDims(format === 'booklet' || format === 'manual-duplex');

  const kpis = computePortfolioRecoveryKpis(entries);
  const healthDist = buildPortfolioHealthDistribution(entries);
  const exposureBars = buildPortfolioExposureBars(entries, exposureCustomerLimit);

  const doc = new jsPDF('p', 'mm', dims.isBooklet ? 'a5' : 'a4');
  const font = applyFonts(doc, assets);

  const ownership: PortfolioPageOwnership[] = [
    { pageNumber: 1, sectionType: 'portfolio-overview' },
  ];

  // Page 1: Header + 3x3 KPI Grid + Charts
  let curY = drawOverviewHeader(doc, font, assets, dateStr, dateTimeStr, dims, false);

  if (hasIncompleteStatements) {
    doc.setFont(font, 'normal');
    doc.setFontSize(dims.isBooklet ? 6 : 7);
    doc.setTextColor(...COLORS.amber);
    doc.text(
      'Note: Authoritative statement unavailable for one or more accounts; fallback recovery balance shown.',
      dims.marginX,
      curY
    );
    curY += 4.5;
  }

  curY = drawKpiGrid(doc, font, kpis, curY, dims);
  curY = drawOverviewCharts(doc, font, exposureBars, kpis.totalReceivable, healthDist, curY, dims);

  // Customer Summary Index (on Page 1 if space permits, else Page 2)
  const minIndexSpaceNeeded = dims.isBooklet ? 34 : 38;
  if (dims.pageH - 22 - curY < minIndexSpaceNeeded) {
    doc.addPage();
    const indexStartPage = doc.getNumberOfPages();
    ownership.push({ pageNumber: indexStartPage, sectionType: 'customer-index' });
    curY = drawOverviewHeader(doc, font, assets, dateStr, dateTimeStr, dims, true);
  }

  doc.setFont(font, 'bold');
  doc.setFontSize(dims.isBooklet ? 8.5 : 9.5);
  doc.setTextColor(...COLORS.navy);
  doc.text('CUSTOMER SUMMARY INDEX', dims.marginX, curY + 2);

  if (!dims.isBooklet) {
    doc.setFont(font, 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...COLORS.slate500);
    doc.text(
      'Click any customer name or statement page reference to jump directly to their ledger.',
      dims.marginX,
      curY + 6
    );
  }

  const indexNameCells = new Map<number, IndexCellBox>();
  const indexPageCells = new Map<number, IndexCellBox>();

  const indexRows = entries.map((e, i) => {
    const status = classifyAccountStatus(e.closingBalance);
    return [
      String(i + 1),
      e.customerName,
      String(e.flaggedInvoiceCount),
      formatSignedINR(e.closingBalance),
      status,
      e.oldestOverdueDays > 0 ? `${e.oldestOverdueDays}d` : '—',
      '...',
    ];
  });

  const indexHead = [
    [
      'Sr No',
      'Customer Name',
      'Flagged Invoices',
      'Ledger Balance',
      'Account Status',
      'Oldest Overdue',
      'Statement Page',
    ],
  ];

  autoTable(doc, {
    startY: curY + (dims.isBooklet ? 4.5 : 8.5),
    head: indexHead,
    body: indexRows,
    theme: 'grid',
    margin: { left: dims.marginX, right: dims.marginX, top: dims.isBooklet ? 24 : 27, bottom: 20 },
    styles: {
      font,
      fontSize: dims.isBooklet ? 6.2 : 7.5,
      cellPadding: dims.isBooklet
        ? { top: 1.5, right: 1.2, bottom: 1.5, left: 1.2 }
        : { top: 2.2, right: 2.2, bottom: 2.2, left: 2.2 },
      textColor: COLORS.slate900,
      lineColor: COLORS.slate200,
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: COLORS.navy,
      textColor: COLORS.white,
      fontStyle: 'bold',
      fontSize: dims.isBooklet ? 6.0 : 7.2,
    },
    alternateRowStyles: {
      fillColor: COLORS.slate50,
    },
    columnStyles: dims.isBooklet
      ? {
          0: { halign: 'center', cellWidth: 9 },
          1: { halign: 'left', fontStyle: 'bold', textColor: COLORS.navy },
          2: { halign: 'center', cellWidth: 14 },
          3: { halign: 'right', cellWidth: 24, fontStyle: 'bold' },
          4: { halign: 'center', cellWidth: 17, fontStyle: 'bold' },
          5: { halign: 'center', cellWidth: 14 },
          6: { halign: 'center', cellWidth: 15, fontStyle: 'bold', textColor: COLORS.navy },
        }
      : {
          0: { halign: 'center', cellWidth: 11 },
          1: { halign: 'left', fontStyle: 'bold', textColor: COLORS.navy },
          2: { halign: 'center', cellWidth: 20 },
          3: { halign: 'right', cellWidth: 30, fontStyle: 'bold' },
          4: { halign: 'center', cellWidth: 22, fontStyle: 'bold' },
          5: { halign: 'center', cellWidth: 20 },
          6: { halign: 'center', cellWidth: 22, fontStyle: 'bold', textColor: COLORS.navy },
        },
    didParseCell: (data) => {
      if (data.section !== 'body') return;
      const entry = entries[data.row.index];
      if (!entry) return;
      const status = classifyAccountStatus(entry.closingBalance);
      if (data.column.index === 3 || data.column.index === 4) {
        if (status === 'Receivable') {
          data.cell.styles.textColor = COLORS.rose;
        } else if (status === 'Advance') {
          data.cell.styles.textColor = COLORS.emerald;
        } else {
          data.cell.styles.textColor = COLORS.slate500;
        }
      }
    },
    didDrawCell: (data) => {
      if (data.section !== 'body') return;
      const pageNum = doc.getNumberOfPages();
      const fillColor: [number, number, number] =
        data.row.index % 2 === 1 ? COLORS.slate50 : COLORS.white;

      if (data.column.index === 1) {
        indexNameCells.set(data.row.index, {
          pageNumber: pageNum,
          x: data.cell.x,
          y: data.cell.y,
          width: data.cell.width,
          height: data.cell.height,
          fillColor,
        });
      } else if (data.column.index === 6) {
        indexPageCells.set(data.row.index, {
          pageNumber: pageNum,
          x: data.cell.x,
          y: data.cell.y,
          width: data.cell.width,
          height: data.cell.height,
          fillColor,
        });
      }
    },
    didDrawPage: (data) => {
      const pageNum = doc.getNumberOfPages();
      const exists = ownership.some((o) => o.pageNumber === pageNum);
      if (!exists) {
        ownership.push({ pageNumber: pageNum, sectionType: 'customer-index' });
      }
      if (data.pageNumber > 1 && pageNum > 1) {
        const owner = ownership.find((o) => o.pageNumber === pageNum);
        if (owner?.sectionType === 'customer-index') {
          drawOverviewHeader(doc, font, assets, dateStr, dateTimeStr, dims, true);
        }
      }
    },
  });

  // Render each embedded customer statement on its own page range
  const pageRanges: CustomerStatementPageRange[] = [];
  const diagnostics: CustomerLayoutDiagnostics[] = [];

  const failedCustomers = entries.filter((e) => !e.hasAuthoritativeBalance).map((e) => e.customerName);

  for (let i = 0; i < uniqueCustomers.length; i++) {
    const c = uniqueCustomers[i];
    options?.onProgress?.({
      stage: 'rendering',
      current: i + 1,
      total: uniqueCustomers.length,
      customerName: c.customerName,
      failures: failedCustomers,
    });

    doc.addPage();
    const stmt = statementMap.get(c.customerId) ?? null;

    if (stmt) {
      const { startPage, endPage, diagnostics: custDiag } = await renderStatementToPdf(doc, autoTable, stmt, {
        renderContext: 'portfolio-embedded',
        isBatchRecovery: true,
        transactionLimit,
        isBookletLayout: dims.isBooklet,
        singlePagePerCustomer: true,
        showAllFiveMonths: true,
        isExpanded: true,
        clipFromIndex: null,
        generatedBy,
      });

      if (custDiag) {
        diagnostics.push(custDiag);
      }

      pageRanges.push({
        customerId: c.customerId,
        customerName: c.customerName,
        startPage,
        endPage,
      });

      for (let p = startPage; p <= endPage; p++) {
        ownership.push({
          pageNumber: p,
          sectionType: 'customer-statement',
          customerId: c.customerId,
          customerName: c.customerName,
          isContinuation: p > startPage,
        });
      }
    } else {
      const pageNum = doc.getNumberOfPages();
      doc.setFont(font, 'bold');
      doc.setFontSize(12);
      doc.setTextColor(...COLORS.slate900);
      doc.text(c.customerName, dims.marginX, 30);
      doc.setFont(font, 'normal');
      doc.setFontSize(9);
      doc.setTextColor(...COLORS.rose);
      doc.text(
        'Statement data could not be loaded for this customer during report generation.',
        dims.marginX,
        40
      );

      pageRanges.push({
        customerId: c.customerId,
        customerName: c.customerName,
        startPage: pageNum,
        endPage: pageNum,
      });

      ownership.push({
        pageNumber: pageNum,
        sectionType: 'customer-statement',
        customerId: c.customerId,
        customerName: c.customerName,
        isContinuation: false,
      });
    }
  }

  options?.onProgress?.({
    stage: 'finalizing',
    current: uniqueCustomers.length,
    total: uniqueCustomers.length,
    customerName: 'Finalizing index & page numbers...',
    failures: failedCustomers,
  });

  // Backfill dynamic page ranges & clickable links into Customer Summary Index
  pageRanges.forEach((range, idx) => {
    const pageCell = indexPageCells.get(idx);
    if (pageCell) {
      doc.setPage(pageCell.pageNumber);
      doc.setFillColor(...pageCell.fillColor);
      doc.rect(
        pageCell.x + 0.4,
        pageCell.y + 0.4,
        pageCell.width - 0.8,
        pageCell.height - 0.8,
        'F'
      );

      const label =
        range.startPage === range.endPage
          ? String(range.startPage)
          : `${range.startPage}–${range.endPage}`;
      doc.setFont(font, 'bold');
      doc.setFontSize(dims.isBooklet ? 6.2 : 7.5);
      doc.setTextColor(...COLORS.navy);
      doc.text(
        label,
        pageCell.x + pageCell.width / 2,
        pageCell.y + pageCell.height / 2 + 1,
        { align: 'center' }
      );
      if (!dims.isBooklet) {
        doc.link(pageCell.x, pageCell.y, pageCell.width, pageCell.height, {
          pageNumber: range.startPage,
        });
      }
    }

    const nameCell = indexNameCells.get(idx);
    if (nameCell && !dims.isBooklet) {
      doc.setPage(nameCell.pageNumber);
      doc.link(nameCell.x, nameCell.y, nameCell.width, nameCell.height, {
        pageNumber: range.startPage,
      });
    }
  });

  // Single document-wide footer & bottom-right Page X of Y numbering
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    const owner = ownership.find((o) => o.pageNumber === p);
    if (
      owner?.sectionType === 'portfolio-overview' ||
      owner?.sectionType === 'customer-index'
    ) {
      drawPortfolioFooter(doc, font, generatedBy, dateTimeStr, dims);
    }

    doc.setFont(font, 'normal');
    doc.setFontSize(dims.isBooklet ? 6.5 : 7.5);
    doc.setTextColor(...COLORS.slate500);
    doc.text(`Page ${p} of ${totalPages}`, dims.pageW - dims.marginX, dims.footerY, {
      align: 'right',
    });
  }

  const filename = buildPortfolioRecoveryFilename(uniqueCustomers.length, now, format);
  const logicalBytes = new Uint8Array(doc.output('arraybuffer'));

  if (format === 'booklet' || format === 'manual-duplex') {
    options?.onProgress?.({
      stage: 'booklet-imposition',
      current: uniqueCustomers.length,
      total: uniqueCustomers.length,
      customerName: 'Generating booklet...',
      failures: failedCustomers,
    });
    const imposed = await imposePdfAsBooklet(logicalBytes);

    if (format === 'booklet') {
      return {
        doc,
        pdfBytes: imposed.pdfBytes,
        filename,
        format,
        ownership,
        pageRanges,
        kpis,
        diagnostics,
        bookletMeta: {
          logicalPages: imposed.logicalPages,
          paddedPages: imposed.paddedPages,
          physicalSheets: imposed.physicalSheets,
        },
      };
    }

    // Manual Duplex: split combined Booklet PDF into Front (odd asc) & Back (even asc),
    // generate Printing Instructions PDF, and package all 3 into a single ZIP.
    options?.onProgress?.({
      stage: 'preparing-front',
      current: uniqueCustomers.length,
      total: uniqueCustomers.length,
      customerName: 'Preparing front sides...',
      failures: failedCustomers,
    });
    const split = await splitBookletForManualDuplex(imposed.pdfBytes);

    options?.onProgress?.({
      stage: 'preparing-back',
      current: uniqueCustomers.length,
      total: uniqueCustomers.length,
      customerName: 'Preparing back sides...',
      failures: failedCustomers,
    });

    options?.onProgress?.({
      stage: 'generating-instructions',
      current: uniqueCustomers.length,
      total: uniqueCustomers.length,
      customerName: 'Generating printing instructions...',
      failures: failedCustomers,
    });
    const instructionsBytes = generatePrintingInstructionsPdf({
      generatedAtIst: dateTimeStr,
      customerCount: uniqueCustomers.length,
      logicalPages: imposed.logicalPages,
      physicalSheets: imposed.physicalSheets,
      frontPages: split.frontPageIndices.length,
      backPages: split.backPageIndices.length,
    });

    options?.onProgress?.({
      stage: 'packaging',
      current: uniqueCustomers.length,
      total: uniqueCustomers.length,
      customerName: 'Packaging files...',
      failures: failedCustomers,
    });
    const zipBytes = packageManualDuplexZip({
      frontBytes: split.frontBytes,
      backBytes: split.backBytes,
      instructionsBytes,
    });

    return {
      doc,
      pdfBytes: zipBytes,
      filename,
      format,
      ownership,
      pageRanges,
      kpis,
      diagnostics,
      bookletMeta: {
        logicalPages: imposed.logicalPages,
        paddedPages: imposed.paddedPages,
        physicalSheets: imposed.physicalSheets,
      },
      manualDuplexMeta: {
        logicalPages: imposed.logicalPages,
        paddedPages: imposed.paddedPages,
        physicalSheets: imposed.physicalSheets,
        frontPages: split.frontPageIndices.length,
        backPages: split.backPageIndices.length,
        frontPageIndices: split.frontPageIndices,
        backPageIndices: split.backPageIndices,
        frontBytes: split.frontBytes,
        backBytes: split.backBytes,
        instructionsBytes,
      },
    };
  }

  return {
    doc,
    pdfBytes: logicalBytes,
    filename,
    format,
    ownership,
    pageRanges,
    kpis,
    diagnostics,
  };
}

function triggerPdfDownload(pdfBytes: Uint8Array, filename: string) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const mimeType = filename.endsWith('.zip') ? 'application/zip' : 'application/pdf';
  const blob = new Blob([pdfBytes as unknown as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function generateRecoveryReportPdf(
  customers: BatchRecoveryCustomerInput[],
  options?: GenerateRecoveryReportOptions
) {
  const result = await generatePortfolioRecoveryPdfDoc(customers, options);
  triggerPdfDownload(result.pdfBytes, result.filename);
  options?.onComplete?.();
  return result;
}
