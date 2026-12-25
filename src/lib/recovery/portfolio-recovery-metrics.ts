/**
 * Authoritative Portfolio Recovery Report Metrics, Classifications & Filename Helpers
 * Kamna Traders ERP | Accounts Module
 */

export type PortfolioAccountStatus = 'Receivable' | 'Advance' | 'Settled';
export type RecoveryReportFormat = 'singlet' | 'booklet' | 'manual-duplex';

export const MAX_RECOVERY_REPORT_TRANSACTIONS = 15;

export interface RecoveryReportLayoutConfig {
  format: RecoveryReportFormat;
  maxTransactions: number;
  singlePagePerCustomer: boolean;
  chartWidthRatio: number;
  summaryWidthRatio: number;
  adaptiveChartHeight: boolean;
  preserveDetailedNarration: boolean;
  preserveFullTransactionTypes: boolean;
  showAllFiveMonths: boolean;
}

export interface CustomerLayoutDiagnostics {
  customerName: string;
  format: RecoveryReportFormat;
  logicalPageWidthMm: number;
  logicalPageHeightMm: number;
  availableTransactions: number;
  maxPermittedTransactions: number;
  displayedTransactions: number;
  headerHeightMm: number;
  tableHeightMm: number;
  chartHeightMm: number;
  summaryHeightMm: number;
  combinedBlockHeightMm: number;
  footerReservationMm: number;
  usablePageHeightMm: number;
  totalRenderedHeightMm: number;
  remainingSpaceMm: number;
  fittingIterations: number;
  logicalPagesGenerated: number;
}

export interface PortfolioCustomerEntry {
  customerId: string;
  customerName: string;
  closingBalance: number;
  flaggedInvoiceCount: number;
  oldestOverdueDays: number;
  hasAuthoritativeBalance: boolean;
}

export interface PortfolioRecoveryKpis {
  totalReceivable: number;
  totalAdvances: number;
  netReceivable: number;
  recoveryAccounts: number;
  accountsWithDues: number;
  flaggedRecoveryInvoices: number;
  averageReceivable: number;
  highestExposure: number;
  highestExposureCustomer: string;
  highestExposurePercentage: number;
  oldestOverdueDays: number;
}

export interface PortfolioHealthSlice {
  status: PortfolioAccountStatus;
  count: number;
  percentage: number;
}

export interface PortfolioHealthDistribution {
  total: number;
  slices: PortfolioHealthSlice[];
}

export interface PortfolioExposureBar {
  customerId: string;
  customerName: string;
  amount: number;
  percentage: number;
}

export interface PortfolioPageOwnership {
  pageNumber: number;
  sectionType: 'portfolio-overview' | 'customer-index' | 'customer-statement';
  customerId?: string;
  customerName?: string;
  isContinuation?: boolean;
}

export interface CustomerStatementPageRange {
  customerId: string;
  customerName: string;
  startPage: number;
  endPage: number;
}

function round2(n: number): number {
  const r = Math.round(Number(n || 0) * 100) / 100;
  return Math.abs(r) < 0.005 || Object.is(r, -0) ? 0 : r;
}

export function classifyAccountStatus(closingBalance: number): PortfolioAccountStatus {
  const bal = round2(closingBalance);
  if (bal > 0) return 'Receivable';
  if (bal < 0) return 'Advance';
  return 'Settled';
}

/**
 * Computes the 9 authoritative Portfolio Recovery KPIs from signed customer closing balances
 * and invoice-level recovery metadata.
 */
export function computePortfolioRecoveryKpis(
  entries: PortfolioCustomerEntry[]
): PortfolioRecoveryKpis {
  let totalReceivable = 0;
  let totalAdvances = 0;
  let accountsWithDues = 0;
  let flaggedRecoveryInvoices = 0;
  let highestExposure = 0;
  let highestExposureCustomer = 'None';
  let oldestOverdueDays = 0;

  for (const entry of entries) {
    const bal = round2(entry.closingBalance);
    if (bal > 0) {
      totalReceivable += bal;
      accountsWithDues += 1;
      if (bal > highestExposure) {
        highestExposure = bal;
        highestExposureCustomer = entry.customerName;
      }
    } else if (bal < 0) {
      totalAdvances += Math.abs(bal);
    }

    flaggedRecoveryInvoices += Math.max(0, Number(entry.flaggedInvoiceCount || 0));
    if (Number(entry.oldestOverdueDays || 0) > oldestOverdueDays) {
      oldestOverdueDays = Number(entry.oldestOverdueDays || 0);
    }
  }

  totalReceivable = round2(totalReceivable);
  totalAdvances = round2(totalAdvances);
  const netReceivable = round2(totalReceivable - totalAdvances);
  const recoveryAccounts = entries.length;
  const averageReceivable =
    accountsWithDues > 0 ? round2(totalReceivable / accountsWithDues) : 0;
  const highestExposurePercentage =
    totalReceivable > 0 ? round2((highestExposure / totalReceivable) * 100) : 0;

  return {
    totalReceivable,
    totalAdvances,
    netReceivable,
    recoveryAccounts,
    accountsWithDues,
    flaggedRecoveryInvoices,
    averageReceivable,
    highestExposure,
    highestExposureCustomer,
    highestExposurePercentage,
    oldestOverdueDays,
  };
}

export function buildPortfolioHealthDistribution(
  entries: PortfolioCustomerEntry[]
): PortfolioHealthDistribution {
  let receivable = 0;
  let advance = 0;
  let settled = 0;

  for (const entry of entries) {
    const status = classifyAccountStatus(entry.closingBalance);
    if (status === 'Receivable') receivable += 1;
    else if (status === 'Advance') advance += 1;
    else settled += 1;
  }

  const total = entries.length;
  const pct = (c: number) => (total > 0 ? Math.round((c / total) * 100) : 0);

  return {
    total,
    slices: [
      { status: 'Receivable', count: receivable, percentage: pct(receivable) },
      { status: 'Advance', count: advance, percentage: pct(advance) },
      { status: 'Settled', count: settled, percentage: pct(settled) },
    ],
  };
}

/**
 * Builds top N sorted descending positive customer exposure bars (no "Other Customers" aggregation).
 * Percentages are calculated against total positive receivable across ALL entries.
 */
export function buildPortfolioExposureBars(
  entries: PortfolioCustomerEntry[],
  maxBars = 5
): PortfolioExposureBar[] {
  const positiveEntries = entries.filter((e) => round2(e.closingBalance) > 0);
  const totalReceivable = round2(
    positiveEntries.reduce((sum, e) => sum + round2(e.closingBalance), 0)
  );

  return positiveEntries
    .map((e) => {
      const amount = round2(e.closingBalance);
      return {
        customerId: e.customerId,
        customerName: e.customerName,
        amount,
        percentage: totalReceivable > 0 ? round2((amount / totalReceivable) * 100) : 0,
      };
    })
    .sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      const nameCmp = a.customerName.localeCompare(b.customerName);
      return nameCmp !== 0 ? nameCmp : a.customerId.localeCompare(b.customerId);
    })
    .slice(0, Math.max(0, maxBars));
}

/**
 * Formats:
 * - "Portfolio Recovery Report - DD-MM-YYYY - hh.mm AM/PM - N Customer(s) - Singlet.pdf"
 * - "Portfolio Recovery Report - DD-MM-YYYY - hh.mm AM/PM - N Customer(s) - Booklet.pdf"
 * - "Portfolio Recovery Report - DD-MM-YYYY - hh.mm AM/PM - N Customer(s) - Manual Duplex.zip"
 * using Asia/Kolkata (IST) with no colons or unsafe filesystem characters.
 */
export function buildPortfolioRecoveryFilename(
  customerCount: number,
  now: Date = new Date(),
  format: RecoveryReportFormat = 'singlet'
): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  const day = get('day');
  const month = get('month');
  const year = get('year');
  const hour = get('hour').padStart(2, '0');
  const minute = get('minute').padStart(2, '0');
  const dayPeriod = (get('dayPeriod') || 'AM').toUpperCase();

  const count = Math.max(0, Number(customerCount || 0));
  const unit = count === 1 ? 'Customer' : 'Customers';
  if (format === 'manual-duplex') {
    return `Portfolio Recovery Report - ${day}-${month}-${year} - ${hour}.${minute} ${dayPeriod} - ${count} ${unit} - Manual Duplex.zip`;
  }
  const formatLabel = format === 'booklet' ? 'Booklet' : 'Singlet';
  return `Portfolio Recovery Report - ${day}-${month}-${year} - ${hour}.${minute} ${dayPeriod} - ${count} ${unit} - ${formatLabel}.pdf`;
}
