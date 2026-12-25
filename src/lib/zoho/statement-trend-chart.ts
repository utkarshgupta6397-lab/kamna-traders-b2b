import { calculateMonthlyNetMovement } from './monthly-summary';
import {
  DEFAULT_STATEMENT_START_DATE,
} from './customer-statement';
import {
  extractIsoDatePart,
  formatDisplayDateIST,
  getTodayISTString,
} from './statement-filename';

export const TREND_CHART_COLORS = {
  debit: [225, 29, 72] as [number, number, number],        // #E11D48
  credit: [5, 150, 105] as [number, number, number],       // #059669
  balance: [30, 58, 138] as [number, number, number],      // #1E3A8A
  grid: [226, 232, 240] as [number, number, number],       // #E2E8F0
  axisLabel: [100, 116, 139] as [number, number, number],  // #64748B
  zeroLine: [148, 163, 184] as [number, number, number],   // #94A3B8
  title: [26, 39, 102] as [number, number, number],        // #1A2766
  legendText: [51, 65, 85] as [number, number, number],    // #334155
} as const;

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export interface TrendChartPoint {
  key: string;             // 'OB' or 'YYYY-MM'
  label: string;           // 'OB' or 'Aug 26'
  isOpening: boolean;
  debit: number;
  credit: number;
  netMovement: number;
  closingBalance: number;
}

export interface RollingFiveMonthPeriod {
  startDate: string;       // YYYY-MM-DD (1st of month 4 months prior)
  endDate: string;         // YYYY-MM-DD (today in IST or provided asOf)
  monthKeys: string[];     // 5 YYYY-MM keys
  subtitle: string;        // e.g. "Aug 2026 – Dec 2026 · Last 5 Months"
}

export interface RollingChartDataset {
  status: 'ready' | 'unavailable';
  reason?: string;
  period: RollingFiveMonthPeriod;
  points: TrendChartPoint[];
  hasTransactions: boolean;
}

export interface DualAxisScale {
  leftMin: number;
  leftMax: number;
  leftTicks: number[];
  rightMin: number;
  rightMax: number;
  rightTicks: number[];
  zeroFrac: number;        // 0 = bottom of plot, 1 = top of plot
}

export interface TrendChartPdfDoc {
  setDrawColor: (r: number, g: number, b: number) => void;
  setFillColor: (r: number, g: number, b: number) => void;
  setTextColor: (r: number, g: number, b: number) => void;
  setLineWidth: (w: number) => void;
  setFont: (fontName: string, fontStyle?: string) => void;
  setFontSize: (size: number) => void;
  line: (x1: number, y1: number, x2: number, y2: number) => void;
  rect: (x: number, y: number, w: number, h: number, style?: string) => void;
  circle: (x: number, y: number, r: number, style?: string) => void;
  text: (
    text: string | string[],
    x: number,
    y: number,
    options?: { align?: 'left' | 'right' | 'center' | 'justify' }
  ) => void;
}

/**
 * Computes the rolling 5-calendar-month period ending on asOfDate (default: today in IST).
 */
export function resolveRollingFiveMonthPeriod(asOfDate?: string | Date): RollingFiveMonthPeriod {
  const endDate =
    typeof asOfDate === 'string'
      ? extractIsoDatePart(asOfDate) || getTodayISTString()
      : getTodayISTString(asOfDate);

  const [ey, em] = endDate.split('-').map(Number);
  const monthKeys: string[] = [];
  for (let offset = 4; offset >= 0; offset--) {
    let m = em - offset;
    let y = ey;
    while (m <= 0) {
      m += 12;
      y -= 1;
    }
    monthKeys.push(`${y}-${String(m).padStart(2, '0')}`);
  }

  const startDate = `${monthKeys[0]}-01`;
  const startLabel = formatMonthShortYearFull(monthKeys[0]);
  const endLabel = formatMonthShortYearFull(monthKeys[monthKeys.length - 1]);

  return {
    startDate,
    endDate,
    monthKeys,
    subtitle: `${startLabel} \u2013 ${endLabel} \u00b7 Last 5 Months`,
  };
}

function formatMonthShortYearFull(monthKey: string): string {
  const match = monthKey.match(/^(\d{4})-(\d{2})$/);
  if (!match) return monthKey;
  const [, y, mStr] = match;
  const mIdx = parseInt(mStr, 10) - 1;
  return `${SHORT_MONTHS[mIdx] || mStr} ${y}`;
}

export function formatMonthShortLabel(monthKey: string): string {
  const match = monthKey.match(/^(\d{4})-(\d{2})$/);
  if (!match) return monthKey;
  const [, y, mStr] = match;
  const mIdx = parseInt(mStr, 10) - 1;
  return `${SHORT_MONTHS[mIdx] || mStr} ${y.slice(2)}`;
}

/**
 * Generates an inclusive chronological list of YYYY-MM keys between two YYYY-MM-DD dates.
 */
export function generateContinuousMonthKeys(startDate: string, endDate: string): string[] {
  const startPart = extractIsoDatePart(startDate);
  const endPart = extractIsoDatePart(endDate);
  if (!startPart || !endPart) return [];

  const [sy, sm] = startPart.split('-').map(Number);
  const [ey, em] = endPart.split('-').map(Number);
  if (!sy || !sm || !ey || !em) return [];

  const keys: string[] = [];
  let y = sy;
  let m = sm;
  let guard = 0;

  while ((y < ey || (y === ey && m <= em)) && guard < 120) {
    keys.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    guard += 1;
  }
  return keys;
}

/**
 * Prepares the independent rolling 5-month chart dataset from authoritative
 * full-statement transactions without mutating statement accounting.
 */
export function buildRollingFiveMonthChartData(params: {
  fullOpeningBalance: number;
  fullStatementStartDate?: string | null;
  fullTransactions: Array<{
    date?: string;
    datetime?: string;
    netEffect?: number;
    balanceAfter?: number;
  }>;
  isTruncated?: boolean;
  asOfDate?: string | Date;
  includeLeadingInactiveMonths?: boolean;
}): RollingChartDataset {
  const period = resolveRollingFiveMonthPeriod(params.asOfDate);
  const coverageStart =
    extractIsoDatePart(params.fullStatementStartDate) || DEFAULT_STATEMENT_START_DATE;

  if (params.isTruncated || coverageStart > period.startDate) {
    return {
      status: 'unavailable',
      reason: `Chart data unavailable for full 5-month period (${formatDisplayDateIST(period.startDate)} \u2013 ${formatDisplayDateIST(period.endDate)}).`,
      period,
      points: [],
      hasTransactions: false,
    };
  }

  const fullOpening = Math.round(Number(params.fullOpeningBalance || 0) * 100) / 100;
  const allTxs = params.fullTransactions || [];

  // Compute authoritative Chart Opening Balance immediately before period.startDate
  let chartOpeningBalance = fullOpening;
  let foundFirstInPeriod = false;
  let firstInPeriodOpening: number | null = null;
  let lastPriorBalance: number | null = null;

  const monthAgg = new Map<string, { debit: number; credit: number }>();
  for (const key of period.monthKeys) {
    monthAgg.set(key, { debit: 0, credit: 0 });
  }

  for (const tx of allTxs) {
    const iso = extractIsoDatePart(tx.date || tx.datetime);
    if (!iso) continue;
    const eff = Number(tx.netEffect ?? 0);

    if (iso < period.startDate) {
      chartOpeningBalance = Math.round((chartOpeningBalance + eff) * 100) / 100;
      if (tx.balanceAfter !== undefined && Number.isFinite(Number(tx.balanceAfter))) {
        lastPriorBalance = Math.round(Number(tx.balanceAfter) * 100) / 100;
      }
      continue;
    }

    if (iso > period.endDate) continue;

    if (!foundFirstInPeriod) {
      foundFirstInPeriod = true;
      if (tx.balanceAfter !== undefined && Number.isFinite(Number(tx.balanceAfter))) {
        firstInPeriodOpening = Math.round((Number(tx.balanceAfter) - eff) * 100) / 100;
      }
    }

    const mKey = iso.slice(0, 7);
    const agg = monthAgg.get(mKey);
    if (agg) {
      if (eff > 0) agg.debit += Math.abs(eff);
      else if (eff < 0) agg.credit += Math.abs(eff);
    }
  }

  // Prefer authoritative running balance boundary if available
  if (lastPriorBalance !== null) {
    chartOpeningBalance = lastPriorBalance;
  } else if (firstInPeriodOpening !== null) {
    chartOpeningBalance = firstInPeriodOpening;
  }
  if (Math.abs(chartOpeningBalance) < 0.005 || Object.is(chartOpeningBalance, -0)) {
    chartOpeningBalance = 0;
  }

  // Build chronological 5-month sequence
  const rawMonthly: TrendChartPoint[] = [];
  let running = chartOpeningBalance;
  for (const key of period.monthKeys) {
    const agg = monthAgg.get(key) || { debit: 0, credit: 0 };
    const debit = Math.round(agg.debit * 100) / 100;
    const credit = Math.round(agg.credit * 100) / 100;
    const netMovement = calculateMonthlyNetMovement(debit, credit);
    running = Math.round((running + netMovement) * 100) / 100;
    if (Math.abs(running) < 0.005 || Object.is(running, -0)) {
      running = 0;
    }
    rawMonthly.push({
      key,
      label: formatMonthShortLabel(key),
      isOpening: false,
      debit,
      credit,
      netMovement,
      closingBalance: running,
    });
  }

  // Adaptive limited-history handling:
  // Exclude leading inactive months (debit === 0 && credit === 0) before the first active month,
  // while preserving intermediate and trailing inactive months.
  const firstActiveIdx = rawMonthly.findIndex((m) => m.debit > 0 || m.credit > 0);
  const hasTransactions = firstActiveIdx !== -1;
  const plottedMonthly =
    params.includeLeadingInactiveMonths || !hasTransactions
      ? rawMonthly
      : rawMonthly.slice(firstActiveIdx);

  const points: TrendChartPoint[] = [
    {
      key: 'OB',
      label: 'OB',
      isOpening: true,
      debit: 0,
      credit: 0,
      netMovement: 0,
      closingBalance: chartOpeningBalance,
    },
    ...plottedMonthly,
  ];

  return {
    status: 'ready',
    period,
    points,
    hasTransactions,
  };
}

/**
 * Legacy helper retained for general continuous-period chart data preparation.
 */
export function buildMonthlyTrendChartData(params: {
  openingBalance: number;
  closingBalance: number;
  startDate: string;
  endDate: string;
  transactions: Array<{
    date?: string;
    datetime?: string;
    netEffect?: number;
    debit?: number;
    credit?: number;
    amount?: number;
    balanceAfter?: number;
  }>;
}): TrendChartPoint[] {
  const openingBal = Math.round(Number(params.openingBalance || 0) * 100) / 100;
  const monthKeys = generateContinuousMonthKeys(params.startDate, params.endDate);

  const monthAgg = new Map<string, { debit: number; credit: number }>();
  for (const key of monthKeys) {
    monthAgg.set(key, { debit: 0, credit: 0 });
  }

  for (const tx of params.transactions || []) {
    const iso = extractIsoDatePart(tx.date || tx.datetime);
    if (!iso) continue;
    const mKey = iso.slice(0, 7);
    if (!monthAgg.has(mKey)) {
      monthAgg.set(mKey, { debit: 0, credit: 0 });
    }
    const agg = monthAgg.get(mKey)!;
    const eff = Number(tx.netEffect ?? 0);
    if (eff > 0) agg.debit += Math.abs(eff);
    else if (eff < 0) agg.credit += Math.abs(eff);
  }

  const orderedKeys =
    monthKeys.length > 0 ? monthKeys : Array.from(monthAgg.keys()).sort();

  const points: TrendChartPoint[] = [
    {
      key: 'OB',
      label: 'OB',
      isOpening: true,
      debit: 0,
      credit: 0,
      netMovement: 0,
      closingBalance: openingBal,
    },
  ];

  let running = openingBal;
  for (const key of orderedKeys) {
    const agg = monthAgg.get(key) || { debit: 0, credit: 0 };
    const debit = Math.round(agg.debit * 100) / 100;
    const credit = Math.round(agg.credit * 100) / 100;
    const netMovement = calculateMonthlyNetMovement(debit, credit);
    running = Math.round((running + netMovement) * 100) / 100;
    if (Math.abs(running) < 0.005 || Object.is(running, -0)) {
      running = 0;
    }

    points.push({
      key,
      label: formatMonthShortLabel(key),
      isOpening: false,
      debit,
      credit,
      netMovement,
      closingBalance: running,
    });
  }

  return points;
}

/**
 * Formats compact Indian currency for chart axis ticks:
 * ₹0, ₹25K, ₹50K, ₹1L, ₹2.5L, ₹5L, ₹10L, ₹1Cr, -₹50K, -₹2L
 */
export function formatChartCompactINR(
  val: number,
  options: { minusChar?: string } = {}
): string {
  if (!Number.isFinite(val) || Math.abs(val) < 0.5) return '₹0';
  const minus = options.minusChar ?? '-';
  const sign = val < 0 ? minus : '';
  const absVal = Math.abs(val);

  const trim = (n: number, decimals: number) =>
    n.toFixed(decimals).replace(/\.0+$|(\.\d*[1-9])0+$/, '$1');

  if (absVal >= 10000000) {
    const cr = absVal / 10000000;
    return `${sign}₹${trim(cr, cr >= 10 ? 1 : 2)}Cr`;
  }
  if (absVal >= 100000) {
    const l = absVal / 100000;
    return `${sign}₹${trim(l, l >= 10 ? 1 : 2)}L`;
  }
  if (absVal >= 1000) {
    const k = absVal / 1000;
    return `${sign}₹${trim(k, k >= 10 ? 0 : 1)}K`;
  }
  return `${sign}₹${Math.round(absVal)}`;
}

/**
 * Computes tight, readable rounded tick intervals (4–6 major intervals)
 * avoiding excessive unused headroom (e.g. ₹18.45L -> ₹20L, not ₹30L).
 */
function niceStep(range: number, targetIntervals = 5): number {
  if (!Number.isFinite(range) || range <= 0) return 1000;
  const rough = range / Math.max(1, targetIntervals);
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  const candidates = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const stepNorm = candidates.find((c) => c >= norm) ?? 10;
  return stepNorm * mag;
}

/**
 * Computes independent, tightly-fitted scales for Left (Debit/Credit) and
 * Right (Running Balance) while aligning the zero reference line across both axes.
 */
export function computeDualAxisScale(points: TrendChartPoint[]): DualAxisScale {
  const maxBar = Math.max(0, ...points.map((p) => Math.max(p.debit, p.credit)));
  const balances = points.map((p) => p.closingBalance);
  const rawMinBal = balances.length > 0 ? Math.min(0, ...balances) : 0;
  const rawMaxBal = balances.length > 0 ? Math.max(0, ...balances) : 0;

  const rSpanRaw = Math.max(rawMaxBal - rawMinBal, 1000);
  const rStep = niceStep(rSpanRaw * 1.05, 5);
  const rMin = rawMinBal < 0 ? Math.floor((rawMinBal * 1.04) / rStep) * rStep : 0;
  let rMax = rawMaxBal > 0 ? Math.ceil((rawMaxBal * 1.04) / rStep) * rStep : 0;

  if (rMax <= 0) {
    rMax = rStep;
  }

  const rightTicks: number[] = [];
  for (let v = rMin; v <= rMax + rStep * 0.01; v += rStep) {
    rightTicks.push(Math.abs(v) < 0.01 ? 0 : Math.round(v * 100) / 100);
  }

  const rSpan = Math.max(rMax - rMin, 1);
  const zeroFrac = (0 - rMin) / rSpan; // in [0, 1)

  const lTargetMax = maxBar > 0 ? maxBar * 1.06 : 1000;
  const lStep = niceStep(lTargetMax, 4);
  const leftMax = Math.max(lStep, Math.ceil(lTargetMax / lStep) * lStep);
  const leftMin = zeroFrac > 0 ? -(leftMax * zeroFrac) / (1 - zeroFrac) : 0;

  const leftTicks: number[] = [0];
  for (let v = lStep; v <= leftMax + lStep * 0.01; v += lStep) {
    leftTicks.push(Math.round(v * 100) / 100);
  }

  return {
    leftMin,
    leftMax,
    leftTicks,
    rightMin: rMin,
    rightMax: rMax,
    rightTicks,
    zeroFrac,
  };
}

export interface TrendChartDimensions {
  titleH: number;
  subtitleH: number;
  axisTitleH: number;
  plotH: number;
  xLabelH: number;
  legendH: number;
  totalHeight: number;
}

export function measureTrendChartDimensions(options?: {
  plotHeight?: number;
}): TrendChartDimensions {
  const titleH = 4.8;
  const subtitleH = 3.8;
  const axisTitleH = 4.0;
  const plotH = options?.plotHeight ?? 35.0; // ~40% taller than earlier 25–31mm plot
  const xLabelH = 5.5;
  const legendH = 6.0;
  return {
    titleH,
    subtitleH,
    axisTitleH,
    plotH,
    xLabelH,
    legendH,
    totalHeight: titleH + subtitleH + axisTitleH + plotH + xLabelH + legendH,
  };
}

/**
 * Renders the adaptive Monthly Financial Trend dual-axis vector chart into jsPDF.
 */
export function renderMonthlyTrendChart(
  doc: TrendChartPdfDoc,
  params: {
    x: number;
    y: number;
    width: number;
    pdfFont: string;
    points: TrendChartPoint[];
    subtitle?: string;
    unavailableReason?: string;
    hasTransactions?: boolean;
    plotHeight?: number;
  }
): TrendChartDimensions {
  const dims = measureTrendChartDimensions({ plotHeight: params.plotHeight });
  const { x, y, width, pdfFont, points } = params;

  // Top accent line matching Statement Summary
  doc.setDrawColor(...TREND_CHART_COLORS.title);
  doc.setLineWidth(0.4);
  doc.line(x, y, x + width, y);

  // Title + Subtitle
  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(8.0);
  doc.setTextColor(...TREND_CHART_COLORS.title);
  doc.text('MONTHLY FINANCIAL TREND', x + 1, y + 4.2);

  if (params.subtitle) {
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(...TREND_CHART_COLORS.axisLabel);
    doc.text(params.subtitle, x + 1, y + 7.6);
  }

  const isCompactWidth = width < 100;
  const leftAxisW = isCompactWidth ? 11.5 : 13.5;
  const rightAxisW = isCompactWidth ? 12.5 : 14.5;
  const axisFontSize = isCompactWidth ? 5.0 : 5.8;
  const plotX = x + leftAxisW;
  const plotW = Math.max(30, width - leftAxisW - rightAxisW);
  const axisTitleY = y + dims.titleH + dims.subtitleH + 2.8;
  const plotY = y + dims.titleH + dims.subtitleH + dims.axisTitleH;
  const plotH = dims.plotH;
  const plotBottomY = plotY + plotH;

  if (params.unavailableReason) {
    doc.setDrawColor(...TREND_CHART_COLORS.grid);
    doc.setLineWidth(0.25);
    doc.rect(plotX, plotY, plotW, plotH, 'S');
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(...TREND_CHART_COLORS.axisLabel);
    doc.text(params.unavailableReason, plotX + plotW / 2, plotY + plotH / 2, {
      align: 'center',
    });
    return dims;
  }

  const scale = computeDualAxisScale(points);

  // Y-Axis Titles
  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(axisFontSize);
  doc.setTextColor(...TREND_CHART_COLORS.axisLabel);
  doc.text('Debit / Credit', plotX - 1.2, axisTitleY, { align: 'right' });

  doc.setTextColor(...TREND_CHART_COLORS.balance);
  doc.text('Running Balance', plotX + plotW + 1.2, axisTitleY, { align: 'left' });

  const yForLeft = (val: number): number => {
    const span = scale.leftMax - scale.leftMin || 1;
    return plotBottomY - ((val - scale.leftMin) / span) * plotH;
  };

  const yForRight = (val: number): number => {
    const span = scale.rightMax - scale.rightMin || 1;
    return plotBottomY - ((val - scale.rightMin) / span) * plotH;
  };

  const zeroY = yForRight(0);

  // Horizontal grid lines + prominent zero reference line
  for (const tick of scale.rightTicks) {
    const ty = yForRight(tick);
    if (ty < plotY - 0.5 || ty > plotBottomY + 0.5) continue;
    if (tick === 0) {
      doc.setDrawColor(...TREND_CHART_COLORS.zeroLine);
      doc.setLineWidth(0.4);
    } else {
      doc.setDrawColor(...TREND_CHART_COLORS.grid);
      doc.setLineWidth(0.18);
    }
    doc.line(plotX, ty, plotX + plotW, ty);
  }

  // Right Y-axis tick labels (Navy, Running Balance)
  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(axisFontSize);
  doc.setTextColor(...TREND_CHART_COLORS.balance);
  for (const tick of scale.rightTicks) {
    const ty = yForRight(tick);
    if (ty < plotY - 0.5 || ty > plotBottomY + 0.5) continue;
    doc.text(formatChartCompactINR(tick), plotX + plotW + 1.8, ty + 0.9, { align: 'left' });
  }

  // Left Y-axis tick labels (Slate, Debit / Credit >= 0)
  doc.setTextColor(...TREND_CHART_COLORS.axisLabel);
  for (const tick of scale.leftTicks) {
    const ty = yForLeft(tick);
    if (ty < plotY - 0.5 || ty > plotBottomY + 0.5) continue;
    doc.text(formatChartCompactINR(tick), plotX - 1.8, ty + 0.9, { align: 'right' });
  }

  // Dynamic category allocation: compact dedicated slot for OB, adaptive slots for 1..5 months
  const monthCount = Math.max(1, points.filter((p) => !p.isOpening).length);
  const hasOpening = points.length > 0 && points[0].isOpening;
  const obSlotW = hasOpening ? Math.min(11.5, plotW * 0.13) : 0;
  const remainingW = Math.max(12, plotW - obSlotW);
  const monthSlotW = remainingW / monthCount;

  // Dynamic bar width: scales inversely with number of plotted months, clamped cleanly
  const barGroupMaxW = monthSlotW * 0.68;
  const barGap = Math.max(0.7, Math.min(1.4, monthSlotW * 0.05));
  const rawBarW = (barGroupMaxW - barGap) / 2;
  const barW = Math.max(3.0, Math.min(10.5, rawBarW));

  const getCenterX = (idx: number): number => {
    if (hasOpening && idx === 0) {
      return plotX + obSlotW * 0.5;
    }
    const mIdx = hasOpening ? idx - 1 : idx;
    return plotX + obSlotW + (mIdx + 0.5) * monthSlotW;
  };

  const lineCoords: Array<{ cx: number; cy: number }> = [];

  points.forEach((pt, idx) => {
    const centerX = getCenterX(idx);

    if (!pt.isOpening) {
      if (pt.debit > 0) {
        const topY = yForLeft(pt.debit);
        const barH = Math.max(0.4, zeroY - topY);
        doc.setFillColor(...TREND_CHART_COLORS.debit);
        doc.rect(centerX - barGap / 2 - barW, topY, barW, barH, 'F');
      }

      if (pt.credit > 0) {
        const topY = yForLeft(pt.credit);
        const barH = Math.max(0.4, zeroY - topY);
        doc.setFillColor(...TREND_CHART_COLORS.credit);
        doc.rect(centerX + barGap / 2, topY, barW, barH, 'F');
      }
    }

    lineCoords.push({
      cx: centerX,
      cy: yForRight(pt.closingBalance),
    });
  });

  // Running Balance line (#1E3A8A)
  doc.setDrawColor(...TREND_CHART_COLORS.balance);
  doc.setLineWidth(0.55);
  for (let i = 1; i < lineCoords.length; i++) {
    const prev = lineCoords[i - 1];
    const curr = lineCoords[i];
    doc.line(prev.cx, prev.cy, curr.cx, curr.cy);
  }

  // Circular markers on Running Balance line
  doc.setFillColor(...TREND_CHART_COLORS.balance);
  doc.setDrawColor(255, 255, 255);
  doc.setLineWidth(0.25);
  for (const pt of lineCoords) {
    doc.circle(pt.cx, pt.cy, 0.9, 'FD');
  }

  // X-axis labels — display EVERY plotted month label (max 5 months + OB)
  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(axisFontSize);
  points.forEach((pt, idx) => {
    doc.setTextColor(...(pt.isOpening ? TREND_CHART_COLORS.balance : TREND_CHART_COLORS.axisLabel));
    doc.text(pt.label, getCenterX(idx), plotBottomY + 4.0, { align: 'center' });
  });

  if (params.hasTransactions === false) {
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(6.0);
    doc.setTextColor(...TREND_CHART_COLORS.axisLabel);
    doc.text('No transactions during this period', plotX + plotW / 2, plotY + 6.0, {
      align: 'center',
    });
  }

  // Compact horizontal legend beneath X-axis with larger symbols
  const legendY = plotBottomY + dims.xLabelH + 3.2;
  let lx = plotX;
  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(6.0);
  doc.setTextColor(...TREND_CHART_COLORS.legendText);

  doc.setFillColor(...TREND_CHART_COLORS.debit);
  doc.rect(lx, legendY - 2.0, 2.4, 2.4, 'F');
  lx += 3.4;
  doc.text('Debit', lx, legendY);
  lx += 12.5;

  doc.setFillColor(...TREND_CHART_COLORS.credit);
  doc.rect(lx, legendY - 2.0, 2.4, 2.4, 'F');
  lx += 3.4;
  doc.text('Credit', lx, legendY);
  lx += 13.5;

  doc.setDrawColor(...TREND_CHART_COLORS.balance);
  doc.setLineWidth(0.55);
  doc.line(lx, legendY - 0.9, lx + 4.8, legendY - 0.9);
  doc.setFillColor(...TREND_CHART_COLORS.balance);
  doc.circle(lx + 2.4, legendY - 0.9, 0.8, 'F');
  lx += 6.0;
  doc.text('Running Balance', lx, legendY);

  return dims;
}
