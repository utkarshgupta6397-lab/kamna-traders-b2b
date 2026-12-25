import { prisma } from '@/lib/db';

export type StandardRangeParam = 'today' | 'yesterday' | '3days' | '7days' | '15days';
export type ExtendedRangeParam = '30days' | '60days' | '90days';
export type SummaryRangeParam = StandardRangeParam | ExtendedRangeParam;

export const STANDARD_RANGES: readonly StandardRangeParam[] = [
  'today',
  'yesterday',
  '3days',
  '7days',
  '15days',
] as const;

export const EXTENDED_RANGES: readonly ExtendedRangeParam[] = [
  '30days',
  '60days',
  '90days',
] as const;

export const ALL_SUMMARY_RANGES: readonly SummaryRangeParam[] = [
  ...STANDARD_RANGES,
  ...EXTENDED_RANGES,
] as const;

export const DEFAULT_BUSINESS_TIMEZONE = 'Asia/Kolkata';
export const EXTENDED_RANGE_DAILY_LIMIT = 2;
export const EXTENDED_QUOTA_EXHAUSTED_MESSAGE =
  'You’ve used both extended date range loads for today. Try again after midnight.';

export interface ExtendedQuotaStatus {
  used: number;
  limit: number;
  remaining: number;
  businessDate: string;
  businessTimezone: string;
  exhaustedMessage: string;
}

export function isExtendedRange(range: string): range is ExtendedRangeParam {
  return (EXTENDED_RANGES as readonly string[]).includes(range);
}

export function isValidSummaryRange(range: string): range is SummaryRangeParam {
  return (ALL_SUMMARY_RANGES as readonly string[]).includes(range);
}

/**
 * Resolves the configured business timezone, falling back to Asia/Kolkata
 * if unset or invalid.
 */
export function getBusinessTimezone(): string {
  const configured =
    process.env.BUSINESS_TIMEZONE?.trim() ||
    process.env.APP_TIMEZONE?.trim() ||
    '';

  if (!configured) {
    return DEFAULT_BUSINESS_TIMEZONE;
  }

  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: configured }).format(new Date());
    return configured;
  } catch {
    console.warn(
      `[ExtendedRangeQuota] Invalid configured business timezone "${configured}", falling back to ${DEFAULT_BUSINESS_TIMEZONE}`
    );
    return DEFAULT_BUSINESS_TIMEZONE;
  }
}

/**
 * Formats a Date as YYYY-MM-DD in the given business timezone.
 */
export function getBusinessDateString(
  date: Date = new Date(),
  timeZone: string = getBusinessTimezone()
): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Computes { startDate, endDate } as YYYY-MM-DD strings in the business timezone,
 * matching existing Accounts Summary lookback conventions.
 */
export function getDateRangeForPeriod(
  range: SummaryRangeParam,
  now: Date = new Date(),
  timeZone: string = getBusinessTimezone()
): { startDate: string; endDate: string } {
  const today = getBusinessDateString(now, timeZone);

  switch (range) {
    case 'today':
      return { startDate: today, endDate: today };
    case 'yesterday': {
      const y = getBusinessDateString(new Date(now.getTime() - 86400_000), timeZone);
      return { startDate: y, endDate: y };
    }
    case '3days':
      return {
        startDate: getBusinessDateString(new Date(now.getTime() - 2 * 86400_000), timeZone),
        endDate: today,
      };
    case '7days':
      return {
        startDate: getBusinessDateString(new Date(now.getTime() - 6 * 86400_000), timeZone),
        endDate: today,
      };
    case '15days':
      return {
        startDate: getBusinessDateString(new Date(now.getTime() - 14 * 86400_000), timeZone),
        endDate: today,
      };
    case '30days':
      return {
        startDate: getBusinessDateString(new Date(now.getTime() - 29 * 86400_000), timeZone),
        endDate: today,
      };
    case '60days':
      return {
        startDate: getBusinessDateString(new Date(now.getTime() - 59 * 86400_000), timeZone),
        endDate: today,
      };
    case '90days':
      return {
        startDate: getBusinessDateString(new Date(now.getTime() - 89 * 86400_000), timeZone),
        endDate: today,
      };
    default:
      return { startDate: today, endDate: today };
  }
}

function buildQuotaStatus(
  usedCount: number,
  businessDate: string,
  businessTimezone: string
): ExtendedQuotaStatus {
  const used = Math.max(0, Math.min(usedCount, EXTENDED_RANGE_DAILY_LIMIT));
  const remaining = Math.max(0, EXTENDED_RANGE_DAILY_LIMIT - used);
  return {
    used,
    limit: EXTENDED_RANGE_DAILY_LIMIT,
    remaining,
    businessDate,
    businessTimezone,
    exhaustedMessage: EXTENDED_QUOTA_EXHAUSTED_MESSAGE,
  };
}

export async function getExtendedRangeQuotaStatus(
  userId: string,
  now: Date = new Date()
): Promise<ExtendedQuotaStatus> {
  const businessTimezone = getBusinessTimezone();
  const businessDate = getBusinessDateString(now, businessTimezone);

  const record = await prisma.accountsSummaryExtendedQuota.findUnique({
    where: {
      userId_businessDate: { userId, businessDate },
    },
  });

  return buildQuotaStatus(record?.usedCount ?? 0, businessDate, businessTimezone);
}

export type ReserveQuotaResult =
  | { status: 'RESERVED'; quota: ExtendedQuotaStatus }
  | { status: 'DEDUPLICATED'; quota: ExtendedQuotaStatus }
  | { status: 'IN_FLIGHT'; quota: ExtendedQuotaStatus }
  | { status: 'EXHAUSTED'; quota: ExtendedQuotaStatus }
  | { status: 'FORBIDDEN'; quota: ExtendedQuotaStatus };

/**
 * Atomically checks idempotency and reserves one extended-range load for the user
 * on the current business calendar day. Concurrent requests serialize on the
 * quota row in PostgreSQL so usedCount can never exceed EXTENDED_RANGE_DAILY_LIMIT.
 */
export async function reserveExtendedRangeQuota(params: {
  userId: string;
  range: ExtendedRangeParam;
  requestId: string;
  now?: Date;
}): Promise<ReserveQuotaResult> {
  const { userId, range, requestId, now = new Date() } = params;
  const businessTimezone = getBusinessTimezone();
  const businessDate = getBusinessDateString(now, businessTimezone);

  return prisma.$transaction(async (tx) => {
    const existingLoad = await tx.accountsSummaryExtendedLoad.findUnique({
      where: { requestId },
    });

    if (existingLoad) {
      const currentQuota = await tx.accountsSummaryExtendedQuota.findUnique({
        where: { userId_businessDate: { userId, businessDate } },
      });
      const quota = buildQuotaStatus(
        currentQuota?.usedCount ?? 0,
        businessDate,
        businessTimezone
      );

      if (existingLoad.userId !== userId) {
        return { status: 'FORBIDDEN', quota };
      }
      if (existingLoad.status === 'COMPLETED') {
        return { status: 'DEDUPLICATED', quota };
      }
      if (existingLoad.status === 'RESERVED') {
        return { status: 'IN_FLIGHT', quota };
      }
      // If status === 'RELEASED', allow re-reserving below
    }

    await tx.accountsSummaryExtendedQuota.upsert({
      where: { userId_businessDate: { userId, businessDate } },
      create: { userId, businessDate, usedCount: 0 },
      update: {},
    });

    const incremented = await tx.accountsSummaryExtendedQuota.updateMany({
      where: {
        userId,
        businessDate,
        usedCount: { lt: EXTENDED_RANGE_DAILY_LIMIT },
      },
      data: {
        usedCount: { increment: 1 },
      },
    });

    const latestQuota = await tx.accountsSummaryExtendedQuota.findUnique({
      where: { userId_businessDate: { userId, businessDate } },
    });
    const quota = buildQuotaStatus(
      latestQuota?.usedCount ?? 0,
      businessDate,
      businessTimezone
    );

    if (incremented.count === 0) {
      return { status: 'EXHAUSTED', quota };
    }

    await tx.accountsSummaryExtendedLoad.upsert({
      where: { requestId },
      create: {
        userId,
        businessDate,
        requestId,
        range,
        status: 'RESERVED',
      },
      update: {
        businessDate,
        range,
        status: 'RESERVED',
      },
    });

    return { status: 'RESERVED', quota };
  });
}

export async function completeExtendedRangeQuota(requestId: string): Promise<void> {
  await prisma.accountsSummaryExtendedLoad.updateMany({
    where: { requestId, status: 'RESERVED' },
    data: { status: 'COMPLETED' },
  });
}

/**
 * Releases a previously reserved extended-range quota slot if the load failed.
 * Guarded by status === 'RESERVED' and usedCount > 0 so it is idempotent.
 */
export async function releaseExtendedRangeQuota(requestId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const load = await tx.accountsSummaryExtendedLoad.findUnique({
      where: { requestId },
    });
    if (!load || load.status !== 'RESERVED') {
      return;
    }

    const transitioned = await tx.accountsSummaryExtendedLoad.updateMany({
      where: { requestId, status: 'RESERVED' },
      data: { status: 'RELEASED' },
    });

    if (transitioned.count > 0) {
      await tx.accountsSummaryExtendedQuota.updateMany({
        where: {
          userId: load.userId,
          businessDate: load.businessDate,
          usedCount: { gt: 0 },
        },
        data: {
          usedCount: { decrement: 1 },
        },
      });
    }
  });
}
