import assert from 'node:assert/strict';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  calculateMonthlyNetMovement,
  getMonthlyNetMovementPresentation,
} from '../lib/zoho/monthly-summary';
import { renderStatementToPdf, type Statement } from '../lib/zoho/pdf-statement-renderer';

async function runTests() {
  console.log('--- Starting Monthly Summary Net Movement Tests ---');

  // 1. Shri Balaji Battery 10-month reference table
  const referenceMonths = [
    { month: 'March 2026', debit: 786201, credit: 150000, expectedNet: 636201, expectedText: '+₹6,36,201.00', expectedTone: 'positive' },
    { month: 'April 2026', debit: 1593201, credit: 1346338, expectedNet: 246863, expectedText: '+₹2,46,863.00', expectedTone: 'positive' },
    { month: 'May 2026', debit: 1179166, credit: 1214266, expectedNet: -35100, expectedText: '−₹35,100.00', expectedTone: 'negative' },
    { month: 'June 2026', debit: 1845437, credit: 1666962, expectedNet: 178475, expectedText: '+₹1,78,475.00', expectedTone: 'positive' },
    { month: 'July 2026', debit: 918751, credit: 678000, expectedNet: 240751, expectedText: '+₹2,40,751.00', expectedTone: 'positive' },
    { month: 'August 2026', debit: 773820, credit: 997880, expectedNet: -224060, expectedText: '−₹2,24,060.00', expectedTone: 'negative' },
    { month: 'September 2026', debit: 49818, credit: 0, expectedNet: 49818, expectedText: '+₹49,818.00', expectedTone: 'positive' },
    { month: 'October 2026', debit: 1820220, credit: 1281107, expectedNet: 539113, expectedText: '+₹5,39,113.00', expectedTone: 'positive' },
    { month: 'November 2026', debit: 378378, credit: 905940, expectedNet: -527562, expectedText: '−₹5,27,562.00', expectedTone: 'negative' },
    { month: 'December 2026', debit: 829883, credit: 330318, expectedNet: 499565, expectedText: '+₹4,99,565.00', expectedTone: 'positive' },
  ] as const;

  for (const row of referenceMonths) {
    const net = calculateMonthlyNetMovement(row.debit, row.credit);
    assert.equal(net, row.expectedNet, `${row.month} net movement mismatch`);
    const pres = getMonthlyNetMovementPresentation(net);
    assert.equal(pres.text, row.expectedText, `${row.month} formatted text mismatch`);
    assert.equal(pres.tone, row.expectedTone, `${row.month} tone mismatch`);
    assert.ok(!pres.text.includes('↙') && !pres.text.includes('↗'), `${row.month} must not contain arrows`);
  }
  console.log('✓ Shri Balaji Battery 10-month reference reconciliation passed');

  // 2. Zero difference, credit-only, decimal precision, and -0 handling
  const zeroNet = calculateMonthlyNetMovement(125000.5, 125000.5);
  assert.equal(zeroNet, 0);
  assert.ok(!Object.is(zeroNet, -0), 'Must not return -0');
  const zeroPres = getMonthlyNetMovementPresentation(zeroNet);
  assert.equal(zeroPres.text, '₹0.00');
  assert.equal(zeroPres.tone, 'neutral');

  const negZeroPres = getMonthlyNetMovementPresentation(-0);
  assert.equal(negZeroPres.text, '₹0.00');
  assert.equal(negZeroPres.tone, 'neutral');

  const creditOnly = calculateMonthlyNetMovement(0, 45000.75);
  assert.equal(creditOnly, -45000.75);
  assert.equal(getMonthlyNetMovementPresentation(creditOnly).text, '−₹45,000.75');

  const decimalNet = calculateMonthlyNetMovement(1000.1, 1000.05);
  assert.equal(decimalNet, 0.05);
  assert.equal(getMonthlyNetMovementPresentation(decimalNet).text, '+₹0.05');
  console.log('✓ Zero, -0, credit-only, and decimal precision checks passed');

  // 3. Individual & Group PDF rendering via renderStatementToPdf
  const sampleStatement: Statement = {
    customer: {
      contactId: '1759923000000110196',
      contactName: 'Shri Balaji Battery',
    },
    openingBalance: -326752.33,
    closingBalance: 1277311.67,
    outstandingReceivable: 1277311.67,
    outstandingPayable: 0,
    isHybrid: false,
    transactionCount: 3,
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
      debugReceivable: 1277311.67,
      debugPayable: 0,
      debugNetClosingBalance: 1277311.67,
      debugIsHybrid: false,
    },
    transactions: [
      {
        id: 'tx-1',
        type: 'invoice',
        date: '2026-12-17',
        description: 'Invoice KT/26-27/4519',
        amount: 330318,
        debit: 330318,
        credit: 0,
        netEffect: 330318,
        balanceAfter: 1108064.67,
      },
      {
        id: 'tx-2',
        type: 'payment',
        date: '2026-12-22',
        description: 'Payment PMT-1',
        amount: 330318,
        debit: 0,
        credit: 330318,
        netEffect: -330318,
        balanceAfter: 777746.67,
      },
      {
        id: 'tx-3',
        type: 'invoice',
        date: '2026-12-24',
        description: 'Invoice KT/26-27/4614',
        amount: 499565,
        debit: 499565,
        credit: 0,
        netEffect: 499565,
        balanceAfter: 1277311.67,
      },
    ],
  };

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const capturedRows: unknown[][] = [];
  const spyAutoTable = (d: unknown, opts: { body?: unknown[][] }) => {
    if (opts?.body) capturedRows.push(...opts.body);
    return (autoTable as unknown as (doc: unknown, o: unknown) => void)(d, opts);
  };

  await renderStatementToPdf(doc, spyAutoTable, sampleStatement, {
    isExpanded: true,
    clipFromIndex: null,
    generatedBy: 'Test Staff',
  });

  // Month header row is at index 1 (after Opening Balance at index 0)
  const monthRow = capturedRows[1] as Array<{ content?: string }>;
  assert.ok(monthRow, 'Expected month summary row in PDF body');
  const monthRunningCell = monthRow[monthRow.length - 1];
  assert.equal(monthRunningCell.content, '+₹4,99,565.00', 'PDF month summary cell must show net movement');

  // Individual transaction rows still retain their cumulative balanceAfter
  const lastTxRow = capturedRows[4] as unknown[];
  assert.ok(String(lastTxRow[lastTxRow.length - 1]).includes('12,77,311.67'));
  console.log('✓ PDF monthly summary cell & transaction running balance parity verified');

  console.log('\nALL MONTHLY SUMMARY TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
