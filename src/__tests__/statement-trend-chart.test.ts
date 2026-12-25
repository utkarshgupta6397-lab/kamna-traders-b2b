import assert from 'node:assert/strict';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  buildRollingFiveMonthChartData,
  computeDualAxisScale,
  formatChartCompactINR,
  renderMonthlyTrendChart,
  resolveRollingFiveMonthPeriod,
} from '../lib/zoho/statement-trend-chart';
import { renderStatementToPdf, type Statement } from '../lib/zoho/pdf-statement-renderer';

async function runTests() {
  console.log('--- Starting Adaptive Rolling 5-Month Chart Tests ---');

  // 1. Rolling 5-month period calculation (including year transition)
  const decPeriod = resolveRollingFiveMonthPeriod('2026-12-25');
  assert.deepEqual(decPeriod.monthKeys, ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  assert.equal(decPeriod.startDate, '2026-08-01');
  assert.equal(decPeriod.endDate, '2026-12-25');
  assert.equal(decPeriod.subtitle, 'Aug 2026 \u2013 Dec 2026 \u00b7 Last 5 Months');

  const febPeriod = resolveRollingFiveMonthPeriod('2026-02-15');
  assert.deepEqual(febPeriod.monthKeys, ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02']);
  assert.equal(febPeriod.startDate, '2025-10-01');
  console.log('✓ Rolling 5-month period & year transition verified');

  // 2. Test Case A — Shri Balaji Battery 5-month chart (OB = ₹9,40,437.67)
  const balajiAllMonths = [
    { month: '2026-03', debit: 786201, credit: 150000 },
    { month: '2026-04', debit: 1593201, credit: 1346338 },
    { month: '2026-05', debit: 1179166, credit: 1214266 },
    { month: '2026-06', debit: 1845437, credit: 1666962 },
    { month: '2026-07', debit: 918751, credit: 678000 },
    { month: '2026-08', debit: 773820, credit: 997880 },
    { month: '2026-09', debit: 49818, credit: 0 },
    { month: '2026-10', debit: 1820220, credit: 1281107 },
    { month: '2026-11', debit: 378378, credit: 905940 },
    { month: '2026-12', debit: 829883, credit: 330318 },
  ];

  const balajiTxs = balajiAllMonths.flatMap((m) => {
    const list: Array<{ date: string; netEffect: number }> = [];
    if (m.debit > 0) list.push({ date: `${m.month}-10`, netEffect: m.debit });
    if (m.credit > 0) list.push({ date: `${m.month}-20`, netEffect: -m.credit });
    return list;
  });

  const balajiDataset = buildRollingFiveMonthChartData({
    fullOpeningBalance: -326752.33,
    fullStatementStartDate: '2026-03-01',
    fullTransactions: balajiTxs,
    asOfDate: '2026-12-25',
  });

  assert.equal(balajiDataset.status, 'ready');
  assert.equal(balajiDataset.hasTransactions, true);
  assert.deepEqual(
    balajiDataset.points.map((p) => p.label),
    ['OB', 'Aug 26', 'Sep 26', 'Oct 26', 'Nov 26', 'Dec 26']
  );
  assert.equal(balajiDataset.points[0].closingBalance, 940437.67, 'Chart OB must be July closing ₹9,40,437.67');
  assert.equal(balajiDataset.points[1].closingBalance, 716377.67);
  assert.equal(balajiDataset.points[2].closingBalance, 766195.67);
  assert.equal(balajiDataset.points[3].closingBalance, 1305308.67);
  assert.equal(balajiDataset.points[4].closingBalance, 777746.67);
  assert.equal(balajiDataset.points[5].closingBalance, 1277311.67);
  console.log('✓ Test Case A (Shri Balaji Battery 5-month OB & closing) passed');

  // 3. Tight Y-axis scaling (18.20L max bar should NOT inflate to 30L)
  const balajiScale = computeDualAxisScale(balajiDataset.points);
  assert.ok(balajiScale.leftMax <= 2200000, `Expected tight leftMax <= 22L, got ${balajiScale.leftMax}`);
  assert.ok(balajiScale.leftTicks.length >= 4 && balajiScale.leftTicks.length <= 7);
  console.log('✓ Tight Y-axis scaling verified (leftMax:', formatChartCompactINR(balajiScale.leftMax), ')');

  // 4. Adaptive limited history: leading inactive months trimmed, intermediate & trailing kept
  const limitedDataset = buildRollingFiveMonthChartData({
    fullOpeningBalance: 50000,
    fullStatementStartDate: '2026-03-01',
    fullTransactions: [
      { date: '2026-10-15', netEffect: 120000 },
      { date: '2026-12-05', netEffect: -40000 },
    ],
    asOfDate: '2026-12-25',
  });
  assert.deepEqual(
    limitedDataset.points.map((p) => p.label),
    ['OB', 'Oct 26', 'Nov 26', 'Dec 26']
  );
  assert.equal(limitedDataset.points[2].debit, 0);
  assert.equal(limitedDataset.points[2].closingBalance, 170000);
  console.log('✓ Adaptive leading-inactive-month trimming & intermediate carry-forward verified');

  // 5. Incomplete / truncated data returns 'unavailable' (never fabricates 0s)
  const unavailableDataset = buildRollingFiveMonthChartData({
    fullOpeningBalance: 0,
    fullStatementStartDate: '2026-11-01',
    fullTransactions: [],
    asOfDate: '2026-12-25',
  });
  assert.equal(unavailableDataset.status, 'unavailable');
  assert.ok(unavailableDataset.reason?.includes('unavailable'));

  const truncatedDataset = buildRollingFiveMonthChartData({
    fullOpeningBalance: 0,
    fullStatementStartDate: '2026-03-01',
    fullTransactions: [],
    isTruncated: true,
    asOfDate: '2026-12-25',
  });
  assert.equal(truncatedDataset.status, 'unavailable');
  console.log('✓ Incomplete/truncated chart data guard verified');

  // 6. Test Case C — Historical statement (Last Month) keeps Summary=Nov & Chart=Aug..Dec
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const texts: string[] = [];
  const origText = doc.text.bind(doc);
  doc.text = ((text: string | string[], x: number, y: number, options?: unknown) => {
    if (Array.isArray(text)) texts.push(...text.map(String));
    else texts.push(String(text));
    return origText(text, x, y, options as never);
  }) as typeof doc.text;

  const novOnlyTxs = balajiTxs.filter((t) => t.date.startsWith('2026-11'));
  const stmt: Statement = {
    customer: { contactId: '1', contactName: 'Shri Balaji Battery' },
    openingBalance: 1305308.67,
    closingBalance: 777746.67,
    outstandingReceivable: 777746.67,
    outstandingPayable: 0,
    isHybrid: false,
    transactionCount: novOnlyTxs.length,
    unpaidInvoices: [],
    isTruncated: false,
    telemetry: {
      customerApiCalls: 1,
      invoiceApiCalls: 0,
      paymentApiCalls: 0,
      billApiCalls: 0,
      totalApiCalls: 1,
      rawInvoicesFetched: 0,
      validInvoicesAfterFilter: 0,
      rawPaymentsFetched: 0,
      validPaymentsAfterFilter: 0,
      rawBillsFetched: 0,
      validBillsAfterFilter: 0,
      debugReceivable: 777746.67,
      debugPayable: 0,
      debugNetClosingBalance: 777746.67,
      debugIsHybrid: false,
    },
    transactions: novOnlyTxs.map((t, i) => ({
      id: `t-${i}`,
      type: t.netEffect > 0 ? 'invoice' : 'payment',
      date: t.date,
      description: t.netEffect > 0 ? `Invoice ${i}` : `Payment ${i}`,
      amount: Math.abs(t.netEffect),
      debit: t.netEffect > 0 ? t.netEffect : 0,
      credit: t.netEffect < 0 ? Math.abs(t.netEffect) : 0,
      netEffect: t.netEffect,
      balanceAfter: 777746.67,
    })),
  };

  await renderStatementToPdf(doc, autoTable, stmt, {
    isExpanded: true,
    clipFromIndex: null,
    generatedBy: 'Tester',
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    fullTransactions: balajiTxs.map((t, i) => ({
      id: `f-${i}`,
      type: t.netEffect > 0 ? 'invoice' : 'payment',
      date: t.date,
      description: `Tx ${i}`,
      amount: Math.abs(t.netEffect),
      netEffect: t.netEffect,
      balanceAfter: 0,
    })),
    fullOpeningBalance: -326752.33,
    fullStatementStartDate: '2026-03-01',
    chartAsOfDate: '2026-12-25',
  });

  const joined = texts.join('\n');
  assert.ok(joined.includes('Aug 2026 \u2013 Dec 2026 \u00b7 Last 5 Months'), 'Chart subtitle must show rolling 5-month period');
  assert.ok(joined.includes('01 Nov 2026 \u2013 30 Nov 2026'), 'Summary subtitle must show selected Nov period');
  assert.ok(joined.includes('Debit / Credit'), 'Left Y-axis title required');
  assert.ok(joined.includes('Running Balance'), 'Right Y-axis title & legend required');
  assert.ok(joined.includes('7,77,746.67'), 'Summary closing balance must remain Nov closing');
  console.log('✓ Test Case C (Historical Last Month independence) verified');

  // 7. Zero-transaction 5-month period note
  const emptyChartDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const emptyTexts: string[] = [];
  const origEmptyText = emptyChartDoc.text.bind(emptyChartDoc);
  emptyChartDoc.text = ((text: string | string[], x: number, y: number, options?: unknown) => {
    if (Array.isArray(text)) emptyTexts.push(...text.map(String));
    else emptyTexts.push(String(text));
    return origEmptyText(text, x, y, options as never);
  }) as typeof emptyChartDoc.text;

  const zeroDataset = buildRollingFiveMonthChartData({
    fullOpeningBalance: 15000,
    fullStatementStartDate: '2026-03-01',
    fullTransactions: [],
    asOfDate: '2026-12-25',
  });
  renderMonthlyTrendChart(emptyChartDoc, {
    x: 12,
    y: 40,
    width: 117,
    pdfFont: 'helvetica',
    points: zeroDataset.points,
    subtitle: zeroDataset.period.subtitle,
    hasTransactions: zeroDataset.hasTransactions,
  });
  assert.ok(emptyTexts.join('\n').includes('No transactions during this period'));
  console.log('✓ Zero-transaction chart note verified');

  console.log('\nALL ADAPTIVE ROLLING 5-MONTH CHART TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
