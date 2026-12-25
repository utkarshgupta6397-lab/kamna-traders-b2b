import assert from 'node:assert/strict';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  buildCustomerStatementFilename,
  resolveEffectiveStatementPeriod,
  sanitizeCustomerNameForFilename,
} from '../lib/zoho/statement-filename';
import { renderStatementToPdf, type Statement } from '../lib/zoho/pdf-statement-renderer';

function makeStatement(txCount: number, opts?: { closingBalance?: number; openingBalance?: number }): Statement {
  const openingBalance = opts?.openingBalance ?? -326752.33;
  const transactions = Array.from({ length: txCount }, (_, idx) => {
    const month = String((idx % 10) + 3).padStart(2, '0');
    const day = String((idx % 25) + 1).padStart(2, '0');
    const isDebit = idx % 2 === 0;
    const amt = 50000 + idx * 100;
    return {
      id: `tx-${idx + 1}`,
      type: (isDebit ? 'invoice' : 'payment') as 'invoice' | 'payment',
      date: `2026-${month}-${day}`,
      description: isDebit ? `Invoice KT/26-27/${1000 + idx}` : `Payment PMT-${100 + idx}`,
      amount: amt,
      debit: isDebit ? amt : 0,
      credit: isDebit ? 0 : amt,
      netEffect: isDebit ? amt : -amt,
      balanceAfter: openingBalance + (idx + 1) * 10000,
    };
  });

  const closingBalance = opts?.closingBalance ?? 1277311.67;

  return {
    customer: {
      contactId: '1759923000000110196',
      contactName: 'Shri Balaji Battery',
      gstNo: '09CWPPS5885Q1ZX',
      mobile: '+91-9412637978',
    },
    openingBalance,
    closingBalance,
    outstandingReceivable: closingBalance,
    outstandingPayable: 0,
    isHybrid: false,
    transactionCount: transactions.length,
    unpaidInvoices: [],
    isTruncated: false,
    telemetry: {
      customerApiCalls: 1,
      invoiceApiCalls: 0,
      paymentApiCalls: 1,
      billApiCalls: 0,
      totalApiCalls: 2,
      rawInvoicesFetched: 0,
      validInvoicesAfterFilter: 0,
      rawPaymentsFetched: 0,
      validPaymentsAfterFilter: 0,
      rawBillsFetched: 0,
      validBillsAfterFilter: 0,
      debugReceivable: closingBalance,
      debugPayable: 0,
      debugNetClosingBalance: closingBalance,
      debugIsHybrid: false,
    },
    transactions,
  };
}

async function runTests() {
  console.log('--- Starting PDF Statement Layout & Filename Tests ---');

  // 1. Filename generation tests
  assert.equal(
    buildCustomerStatementFilename({
      customerName: 'Shri Balaji Battery',
      startDate: '2026-03-01',
      endDate: '2026-12-25',
    }),
    'Customer Statement - Shri Balaji Battery - 01-03-2026 to 25-12-2026.pdf'
  );

  assert.equal(
    buildCustomerStatementFilename({
      customerName: 'Atishay Jain',
      startDate: '2026-12-01',
      endDate: '2026-12-25',
    }),
    'Customer Statement - Atishay Jain - 01-12-2026 to 25-12-2026.pdf'
  );

  assert.equal(
    buildCustomerStatementFilename({
      isGroup: true,
      groupCount: 4,
      startDate: '2026-03-01',
      endDate: '2026-12-25',
    }),
    'Group Customer Statements - 01-03-2026 to 25-12-2026 - 4 Customers.pdf'
  );

  assert.equal(
    sanitizeCustomerNameForFilename('M/S A:B*C? "Test" <Firm> | Co.'),
    'M S A B C Test Firm Co'
  );

  const longName = 'A'.repeat(120);
  assert.equal(sanitizeCustomerNameForFilename(longName).length, 80);

  // Empty transaction list still resolves a valid period
  const emptyPeriod = resolveEffectiveStatementPeriod({
    transactions: [],
    now: new Date('2026-12-25T09:00:00.000Z'),
  });
  assert.equal(emptyPeriod.startDate, '2026-03-01');
  assert.equal(emptyPeriod.endDate, '2026-12-25');
  assert.equal(emptyPeriod.displayPeriod, '01 Mar 2026 \u2013 25 Dec 2026');
  console.log('✓ Filename sanitization & statement period resolution passed');

  // 2. Render single-page, 2-page, and multi-page (60 tx) PDFs & check text invariants
  for (const count of [2, 22, 60]) {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const capturedTexts: string[] = [];
    const origText = doc.text.bind(doc);
    doc.text = ((text: string | string[], x: number, y: number, options?: unknown) => {
      if (Array.isArray(text)) capturedTexts.push(...text.map(String));
      else capturedTexts.push(String(text));
      return options !== undefined ? origText(text, x, y, options as never) : origText(text, x, y);
    }) as typeof doc.text;

    await renderStatementToPdf(doc, autoTable, makeStatement(count), {
      isExpanded: true,
      clipFromIndex: null,
      generatedBy: 'Test Staff',
      startDate: '2026-03-01',
      endDate: '2026-12-25',
    });

    const pageCount = doc.getNumberOfPages();
    assert.ok(pageCount >= 1, `Expected >= 1 page for ${count} txs`);

    const allText = capturedTexts.join('\n');
    assert.ok(!allText.includes('ibkPOS.EP208232@icici'), 'QR UPI ID must be completely removed');
    assert.ok(!allText.includes('GRAND TOTALS'), 'Legacy GRAND TOTALS row must be removed');
    assert.ok(allText.includes('STATEMENT SUMMARY'), 'Dedicated STATEMENT SUMMARY must be present');
    assert.ok(allText.includes('Statement Period: 01 Mar 2026 \u2013 25 Dec 2026'), 'Statement Period must be printed');
    assert.ok(allText.includes(`Page ${pageCount} of ${pageCount}`), `Final page number Page ${pageCount} of ${pageCount} must be printed`);
    if (pageCount > 1) {
      assert.ok(allText.includes('Customer Statement (Cont.)'), 'Continuation pages must include Customer Statement (Cont.)');
    }
  }
  console.log('✓ Single-page, multi-page, QR removal, header/footer & summary checks passed');

  // 3. Advance & Zero closing balance labels
  for (const [bal, expectedLabel] of [
    [-45000, 'Closing Balance / Advance Balance'],
    [0, 'Closing Balance / Settled'],
  ] as const) {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const capturedTexts: string[] = [];
    const origText = doc.text.bind(doc);
    doc.text = ((text: string | string[], x: number, y: number, options?: unknown) => {
      if (Array.isArray(text)) capturedTexts.push(...text.map(String));
      else capturedTexts.push(String(text));
      return options !== undefined ? origText(text, x, y, options as never) : origText(text, x, y);
    }) as typeof doc.text;

    await renderStatementToPdf(doc, autoTable, makeStatement(3, { closingBalance: bal }), {
      isExpanded: true,
      clipFromIndex: null,
      generatedBy: 'Test Staff',
      startDate: '2026-03-01',
      endDate: '2026-12-25',
    });

    const normalizedText = capturedTexts.join(' ').replace(/\s+/g, ' ');
    assert.ok(normalizedText.includes(expectedLabel), `Expected ${expectedLabel} for balance ${bal}`);
  }
  console.log('✓ Advance & Settled summary labels verified');

  console.log('\nALL PDF STATEMENT LAYOUT TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
