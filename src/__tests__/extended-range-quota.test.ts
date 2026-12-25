import assert from 'node:assert/strict';
import { prisma } from '../lib/db';
import {
  EXTENDED_QUOTA_EXHAUSTED_MESSAGE,
  getBusinessTimezone,
  getBusinessDateString,
  getDateRangeForPeriod,
  getExtendedRangeQuotaStatus,
  reserveExtendedRangeQuota,
  completeExtendedRangeQuota,
  releaseExtendedRangeQuota,
} from '../lib/accounts/extended-range-quota';
import { GET as summaryGet } from '../app/api/accounts/summary/route';
import { POST as summaryRefreshPost } from '../app/api/accounts/summary/refresh/route';

async function runTests() {
  console.log('--- Starting Extended Date Range & Quota Tests ---');

  const testUser = await prisma.user.create({
    data: {
      name: 'Quota Test Staff',
      mobile: `99999${Date.now().toString().slice(-5)}`,
      role: 'STAFF',
      active: true,
      accounts_summary_view: true,
    },
  });

type GlobalWithTestSession = typeof globalThis & {
  __TEST_SESSION__?: Record<string, unknown> | null;
};
const testGlobal = globalThis as GlobalWithTestSession;
  const prevBusinessTz = process.env.BUSINESS_TIMEZONE;
  const prevAppTz = process.env.APP_TIMEZONE;
  const prevTestSession = testGlobal.__TEST_SESSION__;

  try {
    // 1. Timezone resolution & fallback
    delete process.env.BUSINESS_TIMEZONE;
    delete process.env.APP_TIMEZONE;
    assert.equal(getBusinessTimezone(), 'Asia/Kolkata');

    process.env.BUSINESS_TIMEZONE = 'Invalid/Timezone_Name';
    assert.equal(getBusinessTimezone(), 'Asia/Kolkata');

    process.env.BUSINESS_TIMEZONE = 'America/New_York';
    assert.equal(getBusinessTimezone(), 'America/New_York');

    // 2. Date range calculation conventions
    const fixedUtc = new Date('2026-12-25T15:00:00.000Z'); // 2026-12-25 10:00 in America/New_York
    assert.deepEqual(getDateRangeForPeriod('today', fixedUtc, 'America/New_York'), {
      startDate: '2026-12-25',
      endDate: '2026-12-25',
    });
    assert.deepEqual(getDateRangeForPeriod('30days', fixedUtc, 'America/New_York'), {
      startDate: '2026-11-26',
      endDate: '2026-12-25',
    });
    assert.deepEqual(getDateRangeForPeriod('60days', fixedUtc, 'America/New_York'), {
      startDate: '2026-10-27',
      endDate: '2026-12-25',
    });
    assert.deepEqual(getDateRangeForPeriod('90days', fixedUtc, 'America/New_York'), {
      startDate: '2026-09-27',
      endDate: '2026-12-25',
    });
    console.log('✓ Timezone fallback & date range calculations verified');

    // 3. First two loads succeed across different extended ranges, third is blocked
    process.env.BUSINESS_TIMEZONE = 'Asia/Kolkata';
    const day1 = new Date('2026-12-25T10:00:00.000Z');

    const res1 = await reserveExtendedRangeQuota({
      userId: testUser.id,
      range: '30days',
      requestId: `req-1-${testUser.id}`,
      now: day1,
    });
    assert.equal(res1.status, 'RESERVED');
    assert.equal(res1.quota.used, 1);
    assert.equal(res1.quota.remaining, 1);
    await completeExtendedRangeQuota(`req-1-${testUser.id}`);

    // Duplicate/retry of the same logical load counts at most once
    const dup1 = await reserveExtendedRangeQuota({
      userId: testUser.id,
      range: '30days',
      requestId: `req-1-${testUser.id}`,
      now: day1,
    });
    assert.equal(dup1.status, 'DEDUPLICATED');
    assert.equal(dup1.quota.used, 1);
    assert.equal(dup1.quota.remaining, 1);

    const res2 = await reserveExtendedRangeQuota({
      userId: testUser.id,
      range: '60days',
      requestId: `req-2-${testUser.id}`,
      now: day1,
    });
    assert.equal(res2.status, 'RESERVED');
    assert.equal(res2.quota.used, 2);
    assert.equal(res2.quota.remaining, 0);
    await completeExtendedRangeQuota(`req-2-${testUser.id}`);

    const res3 = await reserveExtendedRangeQuota({
      userId: testUser.id,
      range: '90days',
      requestId: `req-3-${testUser.id}`,
      now: day1,
    });
    assert.equal(res3.status, 'EXHAUSTED');
    assert.equal(res3.quota.used, 2);
    assert.equal(res3.quota.remaining, 0);
    assert.equal(res3.quota.exhaustedMessage, EXTENDED_QUOTA_EXHAUSTED_MESSAGE);
    console.log('✓ 2-load limit, deduplication, and 3rd-load block verified');

    // 4. Midnight reset in configured business timezone
    process.env.BUSINESS_TIMEZONE = 'America/New_York';
    // 2026-12-26T04:59:59Z is 2026-12-25 23:59:59 EST (before midnight)
    const beforeMidnightNY = new Date('2026-12-26T04:59:59.000Z');
    // 2026-12-26T05:00:01Z is 2026-12-26 00:00:01 EST (after midnight)
    const afterMidnightNY = new Date('2026-12-26T05:00:01.000Z');

    assert.equal(getBusinessDateString(beforeMidnightNY, 'America/New_York'), '2026-12-25');
    assert.equal(getBusinessDateString(afterMidnightNY, 'America/New_York'), '2026-12-26');

    const beforeStatus = await getExtendedRangeQuotaStatus(testUser.id, beforeMidnightNY);
    assert.equal(beforeStatus.used, 2);
    assert.equal(beforeStatus.remaining, 0);

    const afterStatus = await getExtendedRangeQuotaStatus(testUser.id, afterMidnightNY);
    assert.equal(afterStatus.used, 0);
    assert.equal(afterStatus.remaining, 2);
    console.log('✓ Midnight reset in configured business timezone verified');

    // 5. Failed load releases reserved use (idempotently)
    const releaseReqId = `req-release-${testUser.id}`;
    const reservedForRelease = await reserveExtendedRangeQuota({
      userId: testUser.id,
      range: '30days',
      requestId: releaseReqId,
      now: afterMidnightNY,
    });
    assert.equal(reservedForRelease.status, 'RESERVED');
    assert.equal(reservedForRelease.quota.used, 1);

    await releaseExtendedRangeQuota(releaseReqId);
    await releaseExtendedRangeQuota(releaseReqId); // second release is a no-op
    const statusAfterRelease = await getExtendedRangeQuotaStatus(testUser.id, afterMidnightNY);
    assert.equal(statusAfterRelease.used, 0);
    assert.equal(statusAfterRelease.remaining, 2);
    console.log('✓ Failed load release & idempotent rollback verified');

    // 6. Simultaneous / concurrent requests cannot exceed the limit of 2
    const concurrentResults = await Promise.all(
      [1, 2, 3, 4, 5].map((idx) =>
        reserveExtendedRangeQuota({
          userId: testUser.id,
          range: idx % 2 === 0 ? '60days' : '90days',
          requestId: `req-conc-${idx}-${testUser.id}`,
          now: afterMidnightNY,
        })
      )
    );
    const reservedCount = concurrentResults.filter((r) => r.status === 'RESERVED').length;
    const exhaustedCount = concurrentResults.filter((r) => r.status === 'EXHAUSTED').length;
    assert.equal(reservedCount, 2, `Expected exactly 2 concurrent reservations, got ${reservedCount}`);
    assert.equal(exhaustedCount, 3, `Expected 3 concurrent rejections, got ${exhaustedCount}`);

    const postConcurrentStatus = await getExtendedRangeQuotaStatus(testUser.id, afterMidnightNY);
    assert.equal(postConcurrentStatus.used, 2);
    assert.equal(postConcurrentStatus.remaining, 0);
    console.log('✓ Simultaneous requests atomically capped at 2');

    // 7. API route permissions & HTTP 429 enforcement
    process.env.BUSINESS_TIMEZONE = 'Asia/Kolkata';

    // Unauthenticated
    testGlobal.__TEST_SESSION__ = null;
    const unauthRes = await summaryGet();
    assert.equal(unauthRes.status, 401);

    // Authenticated without permission
    testGlobal.__TEST_SESSION__ = {
      userId: testUser.id,
      role: 'STAFF',
      name: testUser.name,
      accounts_summary_view: false,
    };
    const forbiddenRes = await summaryGet();
    assert.equal(forbiddenRes.status, 401);

    // Authenticated with permission
    testGlobal.__TEST_SESSION__ = {
      userId: testUser.id,
      role: 'STAFF',
      name: testUser.name,
      accounts_summary_view: true,
    };
    const authGetRes = await summaryGet();
    assert.equal(authGetRes.status, 200);
    const authGetBody = await authGetRes.json();
    assert.equal(authGetBody.success, true);
    assert.ok(authGetBody.extendedQuota);
    assert.equal(authGetBody.extendedQuota.limit, 2);

    // Refresh route blocks 3rd extended-range load for today (2026-12-25) with 429
    // Clear global cooldown in cache temporarily if needed by checking today's date
    const todayBizDate = getBusinessDateString(new Date(), 'Asia/Kolkata');
    await prisma.accountsSummaryExtendedQuota.upsert({
      where: { userId_businessDate: { userId: testUser.id, businessDate: todayBizDate } },
      create: { userId: testUser.id, businessDate: todayBizDate, usedCount: 2 },
      update: { usedCount: 2 },
    });

    // Ensure no cooldown or lock interferes with testing the quota 429 path
    const refreshReq = new Request('http://localhost/api/accounts/summary/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ range: '90days', requestId: `api-3rd-${testUser.id}` }),
    });
    const refreshRes = await summaryRefreshPost(refreshReq);
    // Note: if global cooldown is active on singleton cache, it may return 429 with cooldownRemaining;
    // otherwise it returns 429 with EXTENDED_QUOTA_EXHAUSTED_MESSAGE.
    assert.equal(refreshRes.status, 429);
    const refreshBody = await refreshRes.json();
    assert.equal(refreshBody.error, EXTENDED_QUOTA_EXHAUSTED_MESSAGE);
    assert.equal(refreshBody.extendedQuota?.remaining, 0);
    console.log('✓ API route permissions and 429 enforcement verified');

    console.log('\nALL EXTENDED RANGE QUOTA TESTS PASSED!');
  } finally {
    testGlobal.__TEST_SESSION__ = prevTestSession;
    if (prevBusinessTz === undefined) delete process.env.BUSINESS_TIMEZONE;
    else process.env.BUSINESS_TIMEZONE = prevBusinessTz;
    if (prevAppTz === undefined) delete process.env.APP_TIMEZONE;
    else process.env.APP_TIMEZONE = prevAppTz;

    await prisma.user.delete({ where: { id: testUser.id } }).catch(() => null);
    await prisma.$disconnect();
  }
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
