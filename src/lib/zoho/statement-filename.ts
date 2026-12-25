import { DEFAULT_STATEMENT_START_DATE } from './customer-statement';

export interface EffectiveStatementPeriod {
  startDate: string;      // YYYY-MM-DD
  endDate: string;        // YYYY-MM-DD
  displayPeriod: string;  // e.g. "01 Mar 2026 – 25 Dec 2026"
  fileStartDate: string;  // DD-MM-YYYY
  fileEndDate: string;    // DD-MM-YYYY
}

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

/**
 * Returns today's calendar date (YYYY-MM-DD) in Asia/Kolkata (IST).
 */
export function getTodayISTString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Extracts YYYY-MM-DD safely from an ISO date or datetime string without
 * local timezone shifts.
 */
export function extractIsoDatePart(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/**
 * Formats YYYY-MM-DD as "01 Mar 2026" without timezone conversion.
 */
export function formatDisplayDateIST(isoDate: string): string {
  const part = extractIsoDatePart(isoDate);
  if (!part) return isoDate;
  const [y, mStr, d] = part.split('-');
  const mIdx = parseInt(mStr, 10) - 1;
  const month = SHORT_MONTHS[mIdx] || mStr;
  return `${d} ${month} ${y}`;
}

/**
 * Formats YYYY-MM-DD as "01-03-2026" for filenames.
 */
export function formatFilenameDate(isoDate: string): string {
  const part = extractIsoDatePart(isoDate);
  if (!part) return isoDate;
  const [y, m, d] = part.split('-');
  return `${d}-${m}-${y}`;
}

/**
 * Resolves the effective statement period once from request/filter bounds,
 * authoritative statement metadata, or transaction bounds + DEFAULT_STATEMENT_START_DATE.
 */
export function resolveEffectiveStatementPeriod(params: {
  startDate?: string | null;
  endDate?: string | null;
  statementStartDate?: string | null;
  statementEndDate?: string | null;
  transactions?: Array<{ date?: string; datetime?: string }>;
  now?: Date;
}): EffectiveStatementPeriod {
  const todayIst = getTodayISTString(params.now);

  const txDates = (params.transactions || [])
    .map((t) => extractIsoDatePart(t.date || t.datetime))
    .filter((d): d is string => Boolean(d))
    .sort();

  const earliestTx = txDates.length > 0 ? txDates[0] : null;
  const latestTx = txDates.length > 0 ? txDates[txDates.length - 1] : null;

  const explicitStart = extractIsoDatePart(params.startDate);
  const explicitEnd = extractIsoDatePart(params.endDate);
  const metaStart = extractIsoDatePart(params.statementStartDate);
  const metaEnd = extractIsoDatePart(params.statementEndDate);

  let startDate = explicitStart || metaStart || DEFAULT_STATEMENT_START_DATE;
  if (!explicitStart && !metaStart && earliestTx && earliestTx < startDate) {
    startDate = earliestTx;
  }

  let endDate = explicitEnd || metaEnd || todayIst;
  if (!explicitEnd && !metaEnd && latestTx && latestTx > endDate) {
    endDate = latestTx;
  }

  if (startDate > endDate) {
    // Guard against inverted ranges
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }

  return {
    startDate,
    endDate,
    displayPeriod: `${formatDisplayDateIST(startDate)} \u2013 ${formatDisplayDateIST(endDate)}`,
    fileStartDate: formatFilenameDate(startDate),
    fileEndDate: formatFilenameDate(endDate),
  };
}

/**
 * Sanitizes a customer name for safe cross-platform filenames while preserving
 * original capitalization, readable spaces, and valid Unicode characters.
 */
export function sanitizeCustomerNameForFilename(name?: string | null, maxLength = 80): string {
  const raw = (name || '').trim();
  const cleaned = raw
    // Replace Windows/macOS/POSIX reserved filename chars & control chars with spaces
    .replace(/[<>:"/\\|?*\u0000-\u001F\u007F]+/g, ' ')
    // Collapse consecutive whitespace into a single space
    .replace(/\s+/g, ' ')
    // Strip trailing dots/spaces (invalid on Windows)
    .replace(/[. ]+$/g, '')
    .trim();

  if (!cleaned) return 'Customer';
  if (cleaned.length <= maxLength) return cleaned;
  return cleaned.slice(0, maxLength).replace(/[. ]+$/g, '').trim() || 'Customer';
}

/**
 * Builds standardized, human-readable PDF filenames for Individual and Group
 * Customer Statements.
 */
export function buildCustomerStatementFilename(params: {
  customerName?: string | null;
  isGroup?: boolean;
  groupCount?: number;
  startDate?: string | null;
  endDate?: string | null;
  statementStartDate?: string | null;
  statementEndDate?: string | null;
  transactions?: Array<{ date?: string; datetime?: string }>;
  now?: Date;
}): string {
  const period = resolveEffectiveStatementPeriod({
    startDate: params.startDate,
    endDate: params.endDate,
    statementStartDate: params.statementStartDate,
    statementEndDate: params.statementEndDate,
    transactions: params.transactions,
    now: params.now,
  });

  if (params.isGroup) {
    const count = Math.max(1, Number(params.groupCount || 1));
    return `Group Customer Statements - ${period.fileStartDate} to ${period.fileEndDate} - ${count} Customer${count === 1 ? '' : 's'}.pdf`;
  }

  const safeCustomerName = sanitizeCustomerNameForFilename(params.customerName);
  return `Customer Statement - ${safeCustomerName} - ${period.fileStartDate} to ${period.fileEndDate}.pdf`;
}
