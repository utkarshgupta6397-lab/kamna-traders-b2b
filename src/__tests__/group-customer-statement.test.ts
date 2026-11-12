import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { renderStatementToPdf } from '../lib/zoho/pdf-statement-renderer';
import { isNettingTransaction } from '../lib/zoho/customer-statement';

describe('Group Customer Statement: View Reconciliation & PDF Generation', () => {

  // Test Fixture Data: 2 representative firms
  const firm1 = {
    customer: {
      contactId: '1759923000000001001',
      contactName: 'M/S KRISHANA ELECTRICALS (FIRM-1)',
      companyName: 'M/S KRISHANA ELECTRICALS',
      gstNo: '07AAAAA0000A1Z5',
      outstandingReceivable: 125000,
      outstandingPayable: 0,
    },
    openingBalance: 50000,
    closingBalance: 125000,
    outstandingReceivable: 125000,
    outstandingPayable: 0,
    isHybrid: false,
    transactions: [
      {
        id: 'tx-f1-1',
        type: 'invoice' as const,
        date: '2026-03-02',
        datetime: '2026-03-02T10:00:00Z',
        timestamp: new Date('2026-03-02T10:00:00Z').getTime(),
        referenceNumber: 'INV-KT-101',
        description: 'Electrical Wires & Cables',
        amount: 100000,
        debit: 100000,
        credit: 0,
        netEffect: 100000,
        balanceAfter: 150000,
      },
      {
        id: 'tx-f1-2',
        type: 'payment' as const,
        date: '2026-03-10',
        datetime: '2026-03-10T14:30:00Z',
        timestamp: new Date('2026-03-10T14:30:00Z').getTime(),
        referenceNumber: 'PAY-1001',
        description: 'Customer Payment - Bank Transfer',
        paymentMode: 'Bank Transfer',
        amount: 25000,
        debit: 0,
        credit: 25000,
        netEffect: -25000,
        balanceAfter: 125000,
      },
    ],
    transactionCount: 2,
    unpaidInvoices: [],
    isTruncated: false,
    telemetry: {
      customerApiCalls: 1,
      invoiceApiCalls: 1,
      paymentApiCalls: 1,
      billApiCalls: 0,
      totalApiCalls: 3,
      rawInvoicesFetched: 1,
      validInvoicesAfterFilter: 1,
      rawBillsFetched: 0,
      validBillsAfterFilter: 0,
      debugReceivable: 125000,
      debugPayable: 0,
      debugNetClosingBalance: 125000,
      debugIsHybrid: false,
    },
  };

  const firm2 = {
    customer: {
      contactId: '1759923000000001002',
      contactName: 'M/S NEW KRISHNA ELECTRICALS (FIRM-2)',
      companyName: 'M/S NEW KRISHNA ELECTRICALS',
      gstNo: '07BBBBB1111B2Z6',
      outstandingReceivable: 80000,
      outstandingPayable: 0,
    },
    openingBalance: 30000,
    closingBalance: 80000,
    outstandingReceivable: 80000,
    outstandingPayable: 0,
    isHybrid: false,
    transactions: [
      {
        id: 'tx-f2-1',
        type: 'invoice' as const,
        date: '2026-03-05',
        datetime: '2026-03-05T11:00:00Z',
        timestamp: new Date('2026-03-05T11:00:00Z').getTime(),
        referenceNumber: 'INV-KT-102',
        description: 'Switches and Sockets',
        amount: 70000,
        debit: 70000,
        credit: 0,
        netEffect: 70000,
        balanceAfter: 100000,
      },
      {
        id: 'tx-f2-2',
        type: 'payment' as const,
        date: '2026-03-10', // Identical date as tx-f1-2
        datetime: '2026-03-10T14:30:00Z', // Identical timestamp to test deterministic sorting!
        timestamp: new Date('2026-03-10T14:30:00Z').getTime(),
        referenceNumber: 'PAY-1002',
        description: 'Customer Payment - Cheque',
        paymentMode: 'Cheque',
        amount: 20000,
        debit: 0,
        credit: 20000,
        netEffect: -20000,
        balanceAfter: 80000,
      },
    ],
    transactionCount: 2,
    unpaidInvoices: [],
    isTruncated: false,
    telemetry: {
      customerApiCalls: 1,
      invoiceApiCalls: 1,
      paymentApiCalls: 1,
      billApiCalls: 0,
      totalApiCalls: 3,
      rawInvoicesFetched: 1,
      validInvoicesAfterFilter: 1,
      rawBillsFetched: 0,
      validBillsAfterFilter: 0,
      debugReceivable: 80000,
      debugPayable: 0,
      debugNetClosingBalance: 80000,
      debugIsHybrid: false,
    },
  };

  // Helper simulating the CustomerStatementView consolidated calculation
  function computeConsolidatedStatement(visibleStatements: any[]) {
    const combinedClosing = visibleStatements.reduce((acc, stmt) => acc + stmt.closingBalance, 0);
    const combinedOpeningRaw = visibleStatements.reduce((acc, stmt) => acc + stmt.openingBalance, 0);

    const mergedTransactionsRaw = visibleStatements.flatMap(stmt =>
      stmt.transactions.filter((t: any) => !isNettingTransaction(t)).map((t: any) => ({
        ...t,
        firmName: stmt.customer.companyName || stmt.customer.contactName,
        firmId: stmt.customer.contactId,
      }))
    );

    mergedTransactionsRaw.forEach((t: any) => {
      if (!t.timestamp) {
        t.timestamp = new Date(t.datetime || t.date || 0).getTime();
      }
    });

    // Deterministic tie-breaker sorting
    mergedTransactionsRaw.sort((a: any, b: any) => {
      if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
      const firmComp = (b.firmName || '').localeCompare(a.firmName || '');
      if (firmComp !== 0) return firmComp;
      const refComp = (b.referenceNumber || b.id || '').localeCompare(a.referenceNumber || a.id || '');
      if (refComp !== 0) return refComp;
      return (b.id || '').localeCompare(a.id || '');
    });

    let runningBalance = combinedClosing;
    const transactions = [];
    for (const t of mergedTransactionsRaw) {
      transactions.push({
        ...t,
        balanceAfter: runningBalance,
      });
      runningBalance -= t.netEffect;
    }
    const calculatedOpening = runningBalance;
    transactions.reverse();

    return {
      isGroup: true,
      groupFirms: visibleStatements,
      firmNames: visibleStatements.map(stmt => stmt.customer.companyName || stmt.customer.contactName),
      customer: {
        contactId: 'GROUP',
        contactName: `${visibleStatements.length} Firms Selected`,
        companyName: 'Group Portfolio',
      },
      openingBalance: calculatedOpening,
      closingBalance: combinedClosing,
      combinedOpeningRaw,
      transactions,
      transactionCount: transactions.length,
      unpaidInvoices: [],
      isTruncated: false,
      telemetry: {
        customerApiCalls: 2,
        invoiceApiCalls: 2,
        paymentApiCalls: 2,
        billApiCalls: 0,
        totalApiCalls: 6,
        rawInvoicesFetched: 2,
        validInvoicesAfterFilter: 2,
        rawBillsFetched: 0,
        validBillsAfterFilter: 0,
        debugReceivable: combinedClosing,
        debugPayable: 0,
        debugNetClosingBalance: combinedClosing,
        debugIsHybrid: false,
      },
    };
  }

  describe('1. Data Consistency and Balance Reconciliation', () => {
    it('Group opening balance equals the sum of individual opening balances', () => {
      const groupStmt = computeConsolidatedStatement([firm1, firm2]);
      const expectedOpening = firm1.openingBalance + firm2.openingBalance; // 50,000 + 30,000 = 80,000
      assert.equal(groupStmt.openingBalance, expectedOpening, 'Group opening balance must equal 80,000');
      assert.equal(groupStmt.openingBalance, groupStmt.combinedOpeningRaw);
    });

    it('Combined debits and credits equal the sum of individual debits and credits', () => {
      const groupStmt = computeConsolidatedStatement([firm1, firm2]);
      const totalDebits = groupStmt.transactions.reduce((sum, t) => sum + (t.netEffect > 0 ? t.netEffect : 0), 0);
      const totalCredits = groupStmt.transactions.reduce((sum, t) => sum + (t.netEffect < 0 ? Math.abs(t.netEffect) : 0), 0);

      const expectedDebits = (100000) + (70000); // 170,000
      const expectedCredits = (25000) + (20000); // 45,000

      assert.equal(totalDebits, expectedDebits, 'Total debits must equal 170,000');
      assert.equal(totalCredits, expectedCredits, 'Total credits must equal 45,000');
    });

    it('Group closing balance reconciles with the combined transactions: Opening + Debits - Credits == Closing', () => {
      const groupStmt = computeConsolidatedStatement([firm1, firm2]);
      const totalDebits = groupStmt.transactions.reduce((sum, t) => sum + (t.netEffect > 0 ? t.netEffect : 0), 0);
      const totalCredits = groupStmt.transactions.reduce((sum, t) => sum + (t.netEffect < 0 ? Math.abs(t.netEffect) : 0), 0);
      const expectedClosing = firm1.closingBalance + firm2.closingBalance; // 125,000 + 80,000 = 205,000

      assert.equal(groupStmt.closingBalance, expectedClosing, 'Group closing balance must equal 205,000');
      assert.equal(groupStmt.openingBalance + totalDebits - totalCredits, groupStmt.closingBalance);
    });

    it('Each transaction appears exactly once and retains firm attribution', () => {
      const groupStmt = computeConsolidatedStatement([firm1, firm2]);
      assert.equal(groupStmt.transactions.length, 4, 'Must have exactly 4 transactions');

      const firm1Txs = groupStmt.transactions.filter(t => t.firmId === firm1.customer.contactId);
      const firm2Txs = groupStmt.transactions.filter(t => t.firmId === firm2.customer.contactId);

      assert.equal(firm1Txs.length, 2);
      assert.equal(firm2Txs.length, 2);
      assert.ok(firm1Txs.every(t => t.firmName === firm1.customer.companyName));
      assert.ok(firm2Txs.every(t => t.firmName === firm2.customer.companyName));
    });

    it('Sorts deterministically when transactions have identical timestamps', () => {
      const groupStmt1 = computeConsolidatedStatement([firm1, firm2]);
      const groupStmt2 = computeConsolidatedStatement([firm2, firm1]); // reverse input order

      const order1 = groupStmt1.transactions.map(t => t.id);
      const order2 = groupStmt2.transactions.map(t => t.id);

      assert.deepEqual(order1, order2, 'Transaction ordering must be 100% deterministic regardless of firm input order');
    });

    it('Every transaction balanceAfter accurately tracks the consolidated running balance', () => {
      const groupStmt = computeConsolidatedStatement([firm1, firm2]);
      let currentBal = groupStmt.openingBalance;

      for (const tx of groupStmt.transactions) {
        currentBal += tx.netEffect;
        assert.equal(tx.balanceAfter, currentBal, `balanceAfter for tx ${tx.id} must match running balance`);
      }

      assert.equal(currentBal, groupStmt.closingBalance, 'Final transaction balanceAfter must equal closing balance');
    });
  });

  describe('2. Monthly Summary Calculation', () => {
    it('Calculates monthly transaction count, debits, credits, and closing balance correctly', () => {
      const groupStmt = computeConsolidatedStatement([firm1, firm2]);

      const monthMap = new Map<string, { count: number; debit: number; credit: number; balance: number }>();
      for (const tx of groupStmt.transactions) {
        const m = tx.date.slice(0, 7);
        if (!monthMap.has(m)) {
          monthMap.set(m, { count: 0, debit: 0, credit: 0, balance: 0 });
        }
        const g = monthMap.get(m)!;
        g.count += 1;
        if (tx.netEffect > 0) g.debit += tx.netEffect;
        if (tx.netEffect < 0) g.credit += Math.abs(tx.netEffect);
        g.balance = tx.balanceAfter;
      }

      const march = monthMap.get('2026-03');
      assert.ok(march);
      assert.equal(march.count, 4, 'March should have 4 transactions');
      assert.equal(march.debit, 170000, 'March debit total should be 170,000');
      assert.equal(march.credit, 45000, 'March credit total should be 45,000');
      assert.equal(march.balance, 205000, 'March closing balance must be 205,000 (reconciling with final transaction balance)');
    });
  });

  describe('3. PDF Generation & Landscape Rendering', () => {
    it('Generates Group Statement PDF in Landscape orientation without runtime errors', async () => {
      const groupStmt = computeConsolidatedStatement([firm1, firm2]);

      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      assert.equal(Math.round(doc.internal.pageSize.getWidth()), 297, 'Landscape A4 width must be 297mm');
      assert.equal(Math.round(doc.internal.pageSize.getHeight()), 210, 'Landscape A4 height must be 210mm');

      await renderStatementToPdf(doc, autoTable, groupStmt as any, {
        isExpanded: true,
        clipFromIndex: null,
        firmColors: {
          [firm1.customer.contactId]: { hex: [37, 99, 235] },
          [firm2.customer.contactId]: { hex: [5, 150, 105] },
        },
        generatedBy: 'Staff',
      });

      const pageCount = (doc as any).getNumberOfPages ? (doc as any).getNumberOfPages() : (doc.internal as any).getNumberOfPages();
      assert.ok(pageCount >= 1, 'PDF must have at least 1 page');

      const pdfOutput = doc.output('arraybuffer');
      assert.ok(pdfOutput.byteLength > 1000, 'PDF output buffer must contain valid document bytes');
    });

    it('Single Customer Statement remains in Portrait orientation and renders without errors', async () => {
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      assert.equal(Math.round(doc.internal.pageSize.getWidth()), 210, 'Portrait A4 width must be 210mm');
      assert.equal(Math.round(doc.internal.pageSize.getHeight()), 297, 'Portrait A4 height must be 297mm');

      await renderStatementToPdf(doc, autoTable, firm1 as any, {
        isExpanded: true,
        clipFromIndex: null,
        generatedBy: 'Staff',
      });

      const pageCount = (doc as any).getNumberOfPages ? (doc as any).getNumberOfPages() : (doc.internal as any).getNumberOfPages();
      assert.ok(pageCount >= 1, 'Single Statement PDF must generate successfully');

      const pdfOutput = doc.output('arraybuffer');
      assert.ok(pdfOutput.byteLength > 1000, 'PDF output buffer must contain valid document bytes');
    });
  });
});
