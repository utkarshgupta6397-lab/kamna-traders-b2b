import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { PDFDocument } from 'pdf-lib';
import {
  buildPortfolioExposureBars,
  buildPortfolioHealthDistribution,
  buildPortfolioRecoveryFilename,
  classifyAccountStatus,
  computePortfolioRecoveryKpis,
  MAX_RECOVERY_REPORT_TRANSACTIONS,
  type PortfolioCustomerEntry,
} from '../lib/recovery/portfolio-recovery-metrics';
import {
  computeBookletImpositionSheets,
  imposePdfAsBooklet,
} from '../lib/recovery/booklet-imposition';
import {
  generateTwoSheetVerificationFixture,
  MANUAL_DUPLEX_FILENAMES,
  splitBookletForManualDuplex,
} from '../lib/recovery/manual-duplex-packager';
import {
  generatePortfolioRecoveryPdfDoc,
  type BatchRecoveryCustomerInput,
} from '../lib/recovery/recovery-report-generator';
import {
  renderStatementToPdf,
  type Statement,
  type Telemetry,
  type Transaction,
} from '../lib/zoho/pdf-statement-renderer';
import { buildRollingFiveMonthChartData } from '../lib/zoho/statement-trend-chart';

const EMPTY_TELEMETRY: Telemetry = {
  customerApiCalls: 1,
  invoiceApiCalls: 1,
  paymentApiCalls: 1,
  billApiCalls: 0,
  totalApiCalls: 3,
  rawInvoicesFetched: 0,
  validInvoicesAfterFilter: 0,
  rawBillsFetched: 0,
  validBillsAfterFilter: 0,
  debugReceivable: 0,
  debugPayable: 0,
  debugNetClosingBalance: 0,
  debugIsHybrid: false,
};

function makeTx(
  id: string,
  date: string,
  debit: number,
  credit: number,
  balanceAfter: number,
  type: 'invoice' | 'payment' = debit > 0 ? 'invoice' : 'payment'
): Transaction {
  const netEffect = Math.round((debit - credit) * 100) / 100;
  return {
    id,
    date,
    type,
    referenceNumber: `REF-${id}`,
    description: debit > 0 ? `Sales Invoice ${id}` : `Customer Payment ${id}`,
    amount: debit > 0 ? debit : credit,
    debit,
    credit,
    netEffect,
    balanceAfter,
  };
}

function make40TxStatement(customerId: string, customerName: string): Statement {
  const txs: Transaction[] = [];
  let bal = -326752.33;
  // 15 txs in May–Jul 2026, plus 25 txs in Aug–Dec 2026 = 40 txs total
  const dates = [
    '2026-05-05', '2026-05-12', '2026-05-20',
    '2026-06-03', '2026-06-15', '2026-06-24',
    '2026-07-02', '2026-07-10', '2026-07-15', '2026-07-18', '2026-07-22', '2026-07-25', '2026-07-28', '2026-07-29', '2026-07-30',
    '2026-08-05', '2026-08-12', '2026-08-19', '2026-08-25', '2026-08-28',
    '2026-09-01', '2026-09-02', '2026-09-05', '2026-09-12', '2026-09-19', '2026-09-25', '2026-09-28',
    '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-25', '2026-10-28',
    '2026-11-05', '2026-11-12', '2026-11-19', '2026-11-25', '2026-11-28',
    '2026-12-12', '2026-12-17', '2026-12-22', '2026-12-24',
  ];

  dates.forEach((d, idx) => {
    const isPayment = idx % 3 === 1;
    const debit = isPayment ? 0 : 100000 + idx * 1000;
    const credit = isPayment ? 60000 + idx * 500 : 0;
    bal = Math.round((bal + debit - credit) * 100) / 100;
    txs.push(makeTx(String(idx + 1), d, debit, credit, bal));
  });

  return {
    customer: {
      contactId: customerId,
      contactName: customerName,
      companyName: customerName,
      mobile: '9876543210',
      gstNo: '07AAAAA0000A1Z5',
    },
    openingBalance: -326752.33,
    closingBalance: bal,
    outstandingReceivable: bal > 0 ? bal : 0,
    outstandingPayable: 0,
    isHybrid: false,
    transactions: txs,
    transactionCount: txs.length,
    unpaidInvoices: [],
    isTruncated: false,
    telemetry: EMPTY_TELEMETRY,
    statementStartDate: '2026-03-01',
    statementEndDate: '2026-12-25',
  } as Statement;
}

function makeSimpleStatement(
  customerId: string,
  customerName: string,
  closingBalance: number
): Statement {
  const debit = closingBalance >= 0 ? closingBalance : 0;
  const credit = closingBalance < 0 ? Math.abs(closingBalance) : 0;
  return {
    customer: {
      contactId: customerId,
      contactName: customerName,
      companyName: customerName,
    },
    openingBalance: 0,
    closingBalance,
    outstandingReceivable: closingBalance > 0 ? closingBalance : 0,
    outstandingPayable: 0,
    isHybrid: false,
    transactions: [makeTx('1', '2026-12-10', debit, credit, closingBalance)],
    transactionCount: 1,
    unpaidInvoices: [],
    isTruncated: false,
    telemetry: EMPTY_TELEMETRY,
    statementStartDate: '2026-03-01',
    statementEndDate: '2026-12-25',
  } as Statement;
}

function extractPdfStrings(doc: jsPDF): string {
  const pageCount = doc.getNumberOfPages();
  const chunks: string[] = [];
  for (let p = 1; p <= pageCount; p++) {
    const raw = (doc.internal as unknown as { pages: string[][] }).pages[p]?.join('\n') || '';
    chunks.push(raw);
  }
  return chunks.join('\n');
}

async function runTests() {
  console.log('Running Portfolio Recovery Report V3 tests...');

  // 1. Account Status Classification
  assert.equal(classifyAccountStatus(1277311.67), 'Receivable');
  assert.equal(classifyAccountStatus(-57406), 'Advance');
  assert.equal(classifyAccountStatus(0), 'Settled');
  assert.equal(classifyAccountStatus(-0.001), 'Settled');

  // 2. Portfolio KPIs (including negative advance customer)
  const entries: PortfolioCustomerEntry[] = [
    {
      customerId: '1',
      customerName: 'Shri Balaji Battery',
      closingBalance: 1277311.67,
      flaggedInvoiceCount: 2,
      oldestOverdueDays: 60,
      hasAuthoritativeBalance: true,
    },
    {
      customerId: '2',
      customerName: 'ATISHAY JAIN',
      closingBalance: 325500,
      flaggedInvoiceCount: 1,
      oldestOverdueDays: 45,
      hasAuthoritativeBalance: true,
    },
    {
      customerId: '3',
      customerName: 'BRIGHT POWER SYSTEM TECHNOLOGY',
      closingBalance: 120137.8,
      flaggedInvoiceCount: 1,
      oldestOverdueDays: 30,
      hasAuthoritativeBalance: true,
    },
    {
      customerId: '4',
      customerName: 'ANKIT MITTAL',
      closingBalance: -57406,
      flaggedInvoiceCount: 1,
      oldestOverdueDays: 15,
      hasAuthoritativeBalance: true,
    },
  ];

  const kpis = computePortfolioRecoveryKpis(entries);
  assert.equal(kpis.totalReceivable, 1722949.47);
  assert.equal(kpis.totalAdvances, 57406);
  assert.equal(kpis.netReceivable, 1665543.47);
  assert.equal(kpis.recoveryAccounts, 4);
  assert.equal(kpis.accountsWithDues, 3);
  assert.equal(kpis.flaggedRecoveryInvoices, 5);
  assert.equal(kpis.averageReceivable, 574316.49);
  assert.equal(kpis.highestExposure, 1277311.67);
  assert.equal(kpis.highestExposureCustomer, 'Shri Balaji Battery');
  assert.equal(kpis.oldestOverdueDays, 60);

  // 3. Health Distribution
  const dist = buildPortfolioHealthDistribution(entries);
  assert.equal(dist.total, 4);
  assert.deepEqual(
    dist.slices.map((s) => [s.status, s.count, s.percentage]),
    [
      ['Receivable', 3, 75],
      ['Advance', 1, 25],
      ['Settled', 0, 0],
    ]
  );

  // 4. Top-5 Customer Outstanding Exposure (no Other Customers, full denominator, tie-breaking)
  const eightCustomers: PortfolioCustomerEntry[] = [
    { customerId: 'a', customerName: 'Customer A', closingBalance: 1000000, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
    { customerId: 'b', customerName: 'Customer B', closingBalance: 800000, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
    { customerId: 'c', customerName: 'Customer C', closingBalance: 600000, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
    { customerId: 'd', customerName: 'Customer D', closingBalance: 400000, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
    { customerId: 'e', customerName: 'Customer E', closingBalance: 300000, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
    { customerId: 'f', customerName: 'Customer F', closingBalance: 200000, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
    { customerId: 'g', customerName: 'Customer G', closingBalance: 100000, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
    { customerId: 'h', customerName: 'Customer H', closingBalance: 50000, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
    { customerId: 'adv', customerName: 'Advance Cust', closingBalance: -90000, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
    { customerId: 'zero', customerName: 'Settled Cust', closingBalance: 0, flaggedInvoiceCount: 1, oldestOverdueDays: 10, hasAuthoritativeBalance: true },
  ];
  const top5Bars = buildPortfolioExposureBars(eightCustomers, 5);
  assert.equal(top5Bars.length, 5, 'Must cap at top 5 customers with no Other Customers bar');
  assert.equal(top5Bars[0].customerName, 'Customer A');
  // Denominator is 34,50,000 -> 10,00,000 / 34,50,000 = 28.99%
  assert.equal(top5Bars[0].percentage, 28.99);
  assert.equal(top5Bars[4].customerName, 'Customer E');

  // Zero receivable customers -> empty array
  assert.deepEqual(
    buildPortfolioExposureBars(
      [{ customerId: 'z', customerName: 'Zero', closingBalance: 0, flaggedInvoiceCount: 1, oldestOverdueDays: 0, hasAuthoritativeBalance: true }],
      5
    ),
    []
  );

  // Deterministic tie-breaking
  const tiedBars = buildPortfolioExposureBars([
    { customerId: '2', customerName: 'Zebra Traders', closingBalance: 100000, flaggedInvoiceCount: 1, oldestOverdueDays: 0, hasAuthoritativeBalance: true },
    { customerId: '1', customerName: 'Alpha Traders', closingBalance: 100000, flaggedInvoiceCount: 1, oldestOverdueDays: 0, hasAuthoritativeBalance: true },
  ], 5);
  assert.equal(tiedBars[0].customerName, 'Alpha Traders');

  // 5. Filename formatting in IST for Singlet & Booklet
  const fixedDate = new Date('2026-12-25T10:45:00.000Z'); // 16:15 IST = 04.15 PM
  assert.equal(
    buildPortfolioRecoveryFilename(4, fixedDate, 'singlet'),
    'Portfolio Recovery Report - 25-12-2026 - 04.15 PM - 4 Customers - Singlet.pdf'
  );
  assert.equal(
    buildPortfolioRecoveryFilename(4, fixedDate, 'booklet'),
    'Portfolio Recovery Report - 25-12-2026 - 04.15 PM - 4 Customers - Booklet.pdf'
  );
  assert.equal(
    buildPortfolioRecoveryFilename(1, fixedDate, 'booklet'),
    'Portfolio Recovery Report - 25-12-2026 - 04.15 PM - 1 Customer - Booklet.pdf'
  );
  assert.equal(
    buildPortfolioRecoveryFilename(4, fixedDate, 'manual-duplex'),
    'Portfolio Recovery Report - 25-12-2026 - 04.15 PM - 4 Customers - Manual Duplex.zip'
  );

  // 6. Generic Booklet Imposition Algorithm (1, 2, 3, 4, 5, 6, 8, 9, 12, 25 pages)
  for (const n of [1, 2, 3, 4, 5, 6, 8, 9, 12, 25]) {
    const imp = computeBookletImpositionSheets(n);
    assert.equal(imp.paddedPages % 4, 0);
    assert.equal(imp.physicalSheets, imp.paddedPages / 4);
    assert.equal(imp.sheets.length, imp.physicalSheets * 2);
  }
  const imp8 = computeBookletImpositionSheets(8);
  assert.deepEqual(
    imp8.sheets.map((s) => [s.sheetNumber, s.side, s.leftPage, s.rightPage]),
    [
      [1, 'front', 8, 1],
      [1, 'back', 2, 7],
      [2, 'front', 6, 3],
      [2, 'back', 4, 5],
    ]
  );
  const imp12 = computeBookletImpositionSheets(12);
  assert.deepEqual(
    imp12.sheets.map((s) => [s.sheetNumber, s.side, s.leftPage, s.rightPage]),
    [
      [1, 'front', 12, 1],
      [1, 'back', 2, 11],
      [2, 'front', 10, 3],
      [2, 'back', 4, 9],
      [3, 'front', 8, 5],
      [3, 'back', 6, 7],
    ]
  );
  const imp6 = computeBookletImpositionSheets(6);
  assert.equal(imp6.paddedPages, 8);
  assert.equal(imp6.sheets[0].leftPage, null); // Page 8 blank
  assert.equal(imp6.sheets[1].rightPage, null); // Page 7 blank

  // 7. 5-month chart dataset: all 5 calendar months when includeLeadingInactiveMonths is true
  const balajiStmt = make40TxStatement('1759923000000110196', 'Shri Balaji Battery');
  const chartFull = buildRollingFiveMonthChartData({
    fullOpeningBalance: balajiStmt.openingBalance,
    fullStatementStartDate: '2026-03-01',
    fullTransactions: balajiStmt.transactions,
    isTruncated: false,
    asOfDate: '2026-12-25',
    includeLeadingInactiveMonths: true,
  });
  assert.equal(chartFull.status, 'ready');
  assert.equal(chartFull.points.length, 6); // OB + Aug..Dec

  const oneTxStmt = makeSimpleStatement('2', 'ATISHAY JAIN', 325500);
  const chartAll5 = buildRollingFiveMonthChartData({
    fullOpeningBalance: 0,
    fullStatementStartDate: '2026-03-01',
    fullTransactions: oneTxStmt.transactions,
    isTruncated: false,
    asOfDate: '2026-12-25',
    includeLeadingInactiveMonths: true,
  });
  assert.equal(chartAll5.points.length, 6, 'Recovery Report V4 chart always displays OB + all 5 months');

  assert.equal(MAX_RECOVERY_REPORT_TRANSACTIONS, 15);

  // 8. Full 4-customer Singlet PDF generation (Single-page per customer, max 15 txs, 5-month chart, links)
  const stmtMap: Record<string, Statement> = {
    '1759923000000110196': balajiStmt,
    '1759923000029162094': oneTxStmt,
    '1759923000000091101': makeSimpleStatement('1759923000000091101', 'BRIGHT POWER SYSTEM TECHNOLOGY', 120137.8),
    '1759923000025986056': makeSimpleStatement('1759923000025986056', 'ANKIT MITTAL', -57406),
  };

  const batchInputs: BatchRecoveryCustomerInput[] = [
    { customerId: '1759923000000110196', customerName: 'Shri Balaji Battery', totalOutstanding: 249000, invoiceCount: 2, oldestDue: 60, invoices: [] },
    { customerId: '1759923000029162094', customerName: 'ATISHAY JAIN', totalOutstanding: 325500, invoiceCount: 1, oldestDue: 45, invoices: [] },
    { customerId: '1759923000000091101', customerName: 'BRIGHT POWER SYSTEM TECHNOLOGY', totalOutstanding: 120137.8, invoiceCount: 1, oldestDue: 30, invoices: [] },
    { customerId: '1759923000025986056', customerName: 'ANKIT MITTAL', totalOutstanding: 50000, invoiceCount: 1, oldestDue: 15, invoices: [] },
  ];

  const singletReport = await generatePortfolioRecoveryPdfDoc(batchInputs, {
    refreshedBy: 'Tester',
    format: 'singlet',
    transactionLimit: 15,
    exposureCustomerLimit: 5,
    now: fixedDate,
    statementFetcher: async (id) => stmtMap[id] ?? null,
  });

  const singletPages = singletReport.doc.getNumberOfPages();
  assert.equal(singletReport.ownership.length, singletPages);
  assert.equal(singletReport.format, 'singlet');
  assert(singletReport.filename.endsWith(' - 4 Customers - Singlet.pdf'));
  assert.equal(singletPages, 5, '4 customers + 1 overview = 5 logical pages in Singlet');
  for (const r of singletReport.pageRanges) {
    assert.equal(r.startPage, r.endPage, `Singlet customer ${r.customerName} must occupy exactly 1 logical page`);
  }
  for (const d of singletReport.diagnostics) {
    assert.equal(d.logicalPagesGenerated, 1);
    assert(d.displayedTransactions <= 15);
  }

  const singletRaw = extractPdfStrings(singletReport.doc);
  assert(!singletRaw.includes('Chart data unavailable'), 'Truncated embedded statement still renders 5-month chart');
  assert(singletRaw.includes('of 41 Transactions'), 'Truncated embedded statement shows Latest K of 41 Transactions');
  assert(singletReport.doc.output().includes('/Subtype /Link'), 'Singlet Index contains clickable PDF link annotations');

  // 9. Booklet PDF generation & Vector Imposition verification (5 logical -> 8 padded -> 4 physical sides)
  const bookletReport = await generatePortfolioRecoveryPdfDoc(batchInputs, {
    refreshedBy: 'Tester',
    format: 'booklet',
    transactionLimit: 15,
    exposureCustomerLimit: 5,
    now: fixedDate,
    statementFetcher: async (id) => stmtMap[id] ?? null,
  });

  assert.equal(bookletReport.format, 'booklet');
  assert(bookletReport.filename.endsWith(' - 4 Customers - Booklet.pdf'));
  assert(bookletReport.bookletMeta, 'Booklet metadata is populated');
  assert.equal(bookletReport.bookletMeta!.logicalPages, 5, 'Booklet logical pages = 1 overview + 4 single-page customers');
  assert.equal(bookletReport.bookletMeta!.paddedPages, 8);
  assert.equal(bookletReport.bookletMeta!.physicalSheets, 2);
  assert.deepEqual(bookletReport.kpis, singletReport.kpis, 'Singlet and Booklet KPIs must match identically');
  for (const r of bookletReport.pageRanges) {
    assert.equal(r.startPage, r.endPage, `Booklet customer ${r.customerName} must occupy exactly 1 logical page`);
  }

  // 9b. Lengthy narration dynamic fitting stress test on A5 Booklet (must reduce below 15 to fit 1 page)
  const longNarrationTxs = balajiStmt.transactions.map((t, idx) => ({
    ...t,
    paymentMode: idx % 2 === 0 ? 'Bank Transfer' : undefined,
    notes: 'RTGS-HDFCR52026122252761061-SHREE BALAJI BATTERY-0001NBPUXWD3JZ1SSYK-LONG BANK NARRATION DETAILS',
  }));
  const longNarrationStmt: Statement = { ...balajiStmt, transactions: longNarrationTxs };
  const stressBooklet = await generatePortfolioRecoveryPdfDoc(
    [{ customerId: '1759923000000110196', customerName: 'Shri Balaji Battery', totalOutstanding: 249000, invoiceCount: 2, oldestDue: 60, invoices: [] }],
    {
      format: 'booklet',
      transactionLimit: 15,
      now: fixedDate,
      statementFetcher: async () => longNarrationStmt,
    }
  );
  assert.equal(stressBooklet.pageRanges[0].startPage, stressBooklet.pageRanges[0].endPage);
  assert.equal(stressBooklet.diagnostics[0].logicalPagesGenerated, 1);
  assert(stressBooklet.diagnostics[0].displayedTransactions < 15, 'A5 Booklet dynamic fitting reduces count below 15 when lengthy narrations exceed 1 page');

  const imposedPdf = await PDFDocument.load(bookletReport.pdfBytes);
  assert.equal(imposedPdf.getPageCount(), bookletReport.bookletMeta!.physicalSheets * 2);
  const firstSheetSize = imposedPdf.getPage(0).getSize();
  assert(Math.abs(firstSheetSize.width - 841.89) < 1, 'Booklet sheet width is A4 landscape');
  assert(Math.abs(firstSheetSize.height - 595.28) < 1, 'Booklet sheet height is A4 landscape');

  // Verify standalone imposition helper on a 5-page dummy doc
  const dummyDoc = new jsPDF('p', 'mm', 'a5');
  for (let i = 1; i <= 5; i++) {
    if (i > 1) dummyDoc.addPage();
    dummyDoc.text(`Logical Page ${i}`, 20, 20);
  }
  const dummyImposed = await imposePdfAsBooklet(dummyDoc.output('arraybuffer'));
  assert.equal(dummyImposed.logicalPages, 5);
  assert.equal(dummyImposed.paddedPages, 8);
  assert.equal(dummyImposed.physicalSheets, 2);

  // 10. Manual Duplex PDF splitting (2, 4, 6, 8, 20, 100 physical pages) & ZIP packaging
  for (const physCount of [2, 4, 6, 8, 20, 100]) {
    const srcPdf = await PDFDocument.create();
    for (let i = 0; i < physCount; i++) {
      srcPdf.addPage([841.89, 595.28]);
    }
    const split = await splitBookletForManualDuplex(await srcPdf.save());
    assert.equal(split.frontPageIndices.length, physCount / 2);
    assert.equal(split.backPageIndices.length, physCount / 2);
    assert.equal(split.frontPageIndices[0], 1);
    assert.equal(split.frontPageIndices[split.frontPageIndices.length - 1], physCount - 1);
    assert.equal(split.backPageIndices[0], 2);
    assert.equal(split.backPageIndices[split.backPageIndices.length - 1], physCount);

    const frontDoc = await PDFDocument.load(split.frontBytes);
    const backDoc = await PDFDocument.load(split.backBytes);
    assert.equal(frontDoc.getPageCount(), physCount / 2);
    assert.equal(backDoc.getPageCount(), physCount / 2);
    assert(Math.abs(frontDoc.getPage(0).getSize().width - 841.89) < 1);
    assert.equal(frontDoc.getPage(0).getRotation().angle, 0);
    assert.equal(backDoc.getPage(0).getRotation().angle, 0);
  }

  const manualDuplexReport = await generatePortfolioRecoveryPdfDoc(batchInputs, {
    refreshedBy: 'Tester',
    format: 'manual-duplex',
    transactionLimit: 15,
    exposureCustomerLimit: 5,
    now: fixedDate,
    statementFetcher: async (id) => stmtMap[id] ?? null,
  });

  assert.equal(manualDuplexReport.format, 'manual-duplex');
  assert.equal(
    manualDuplexReport.filename,
    'Portfolio Recovery Report - 25-12-2026 - 04.15 PM - 4 Customers - Manual Duplex.zip'
  );
  assert(manualDuplexReport.manualDuplexMeta, 'Manual duplex metadata is populated');
  assert.deepEqual(manualDuplexReport.manualDuplexMeta!.frontPageIndices, [1, 3]);
  assert.deepEqual(manualDuplexReport.manualDuplexMeta!.backPageIndices, [2, 4]);
  assert.deepEqual(manualDuplexReport.kpis, bookletReport.kpis, 'Manual Duplex KPIs match Booklet KPIs');

  const unzipped = unzipSync(manualDuplexReport.pdfBytes);
  const zipKeys = Object.keys(unzipped).sort();
  assert.deepEqual(
    zipKeys,
    [
      MANUAL_DUPLEX_FILENAMES.front,
      MANUAL_DUPLEX_FILENAMES.back,
      MANUAL_DUPLEX_FILENAMES.instructions,
    ].sort(),
    'ZIP contains exactly the 3 expected PDF files'
  );

  const zipFrontDoc = await PDFDocument.load(unzipped[MANUAL_DUPLEX_FILENAMES.front]);
  const zipBackDoc = await PDFDocument.load(unzipped[MANUAL_DUPLEX_FILENAMES.back]);
  const zipInstrDoc = await PDFDocument.load(unzipped[MANUAL_DUPLEX_FILENAMES.instructions]);
  assert.equal(zipFrontDoc.getPageCount(), 2);
  assert.equal(zipBackDoc.getPageCount(), 2);
  assert.equal(zipInstrDoc.getPageCount(), 1);

  const fixture = await generateTwoSheetVerificationFixture();
  assert.equal((await PDFDocument.load(fixture.combinedBytes)).getPageCount(), 4);
  assert.equal((await PDFDocument.load(fixture.frontBytes)).getPageCount(), 2);
  assert.equal((await PDFDocument.load(fixture.backBytes)).getPageCount(), 2);

  // 11. Standalone vs Embedded isolation
  const standaloneDoc = new jsPDF('p', 'mm', 'a4');
  await renderStatementToPdf(standaloneDoc, autoTable, balajiStmt, {
    renderContext: 'standalone',
    isBatchRecovery: false,
    isExpanded: true,
    clipFromIndex: null,
  });
  const standaloneRaw = extractPdfStrings(standaloneDoc);
  assert(!standaloneRaw.includes('Latest 15 of'), 'Standalone statement must not show batch truncation text');
  assert(!standaloneRaw.includes('Latest 20 of'), 'Standalone statement must not show batch truncation text');

  console.log('All Portfolio Recovery Report V3 tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
