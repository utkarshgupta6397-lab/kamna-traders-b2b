import { zipSync } from 'fflate';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { PDFDocument } from 'pdf-lib';

export const MANUAL_DUPLEX_FILENAMES = {
  front: '01 - Print First - Front Sides.pdf',
  back: '02 - Print Second - Back Sides.pdf',
  instructions: '03 - Printing Instructions.pdf',
} as const;

export interface ManualDuplexSplitResult {
  frontBytes: Uint8Array;
  backBytes: Uint8Array;
  /** 1-indexed physical page numbers from the combined Booklet PDF */
  frontPageIndices: number[];
  /** 1-indexed physical page numbers from the combined Booklet PDF (ascending) */
  backPageIndices: number[];
  totalPhysicalPages: number;
}

export interface PrintingInstructionsMeta {
  generatedAtIst: string;
  customerCount: number;
  logicalPages: number;
  physicalSheets: number;
  frontPages: number;
  backPages: number;
}

/**
 * Splits an already-imposed A4 Landscape combined Booklet PDF into:
 * - Front Sides PDF: odd physical pages in ascending order (1, 3, 5, ...)
 * - Back Sides PDF: even physical pages in ascending order (2, 4, 6, ...)
 * Preserves vector graphics, fonts, dimensions, and 0° rotation.
 */
export async function splitBookletForManualDuplex(
  combinedBookletPdfBytes: Uint8Array | ArrayBuffer
): Promise<ManualDuplexSplitResult> {
  const srcDoc = await PDFDocument.load(combinedBookletPdfBytes);
  const totalPhysicalPages = srcDoc.getPageCount();

  if (totalPhysicalPages <= 0 || totalPhysicalPages % 2 !== 0) {
    throw new Error(
      `Invalid combined Booklet PDF page count (${totalPhysicalPages}). Expected a positive even number of physical sides.`
    );
  }

  const frontZeroIndices: number[] = [];
  const frontPageIndices: number[] = [];
  const evenZeroIndices: number[] = [];
  const evenPageIndices: number[] = [];

  for (let p = 1; p <= totalPhysicalPages; p++) {
    if (p % 2 === 1) {
      frontZeroIndices.push(p - 1);
      frontPageIndices.push(p);
    } else {
      evenZeroIndices.push(p - 1);
      evenPageIndices.push(p);
    }
  }

  const backZeroIndices = [...evenZeroIndices];
  const backPageIndices = [...evenPageIndices];

  const frontDoc = await PDFDocument.create();
  const copiedFront = await frontDoc.copyPages(srcDoc, frontZeroIndices);
  copiedFront.forEach((page) => frontDoc.addPage(page));

  const backDoc = await PDFDocument.create();
  const copiedBack = await backDoc.copyPages(srcDoc, backZeroIndices);
  copiedBack.forEach((page) => backDoc.addPage(page));

  const [frontBytes, backBytes] = await Promise.all([frontDoc.save(), backDoc.save()]);

  if (frontDoc.getPageCount() !== backDoc.getPageCount()) {
    throw new Error('Front and Back print batch page counts do not match.');
  }

  const seen = new Set<number>([...frontPageIndices, ...backPageIndices]);
  if (seen.size !== totalPhysicalPages) {
    throw new Error('Page coverage validation failed while splitting booklet PDF.');
  }

  return {
    frontBytes,
    backBytes,
    frontPageIndices,
    backPageIndices,
    totalPhysicalPages,
  };
}

/**
 * Generates a one-page A4 Portrait Printing Instructions PDF optimized for Canon PIXMA G3020.
 */
export function generatePrintingInstructionsPdf(
  meta: PrintingInstructionsMeta
): Uint8Array {
  const doc = new jsPDF('p', 'mm', 'a4');
  const margin = 12;
  const pageW = 210;
  const contentW = pageW - margin * 2;
  const navy: [number, number, number] = [26, 39, 102];
  const dark: [number, number, number] = [15, 23, 42];
  const slate: [number, number, number] = [71, 85, 105];
  const border: [number, number, number] = [203, 213, 225];
  const lightBg: [number, number, number] = [248, 250, 252];
  const amberBg: [number, number, number] = [254, 243, 199];
  const amberText: [number, number, number] = [146, 64, 14];
  const roseBg: [number, number, number] = [255, 241, 242];
  const roseText: [number, number, number] = [190, 18, 60];

  // Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...navy);
  doc.text('Manual Duplex Booklet — Printing Instructions', margin, 14);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...slate);
  doc.text('Optimized for Canon PIXMA G3020 (Single-Sided Rear Tray Printer)', margin, 19);

  doc.setFontSize(7.5);
  doc.text(`Generated: ${meta.generatedAtIst}`, pageW - margin, 14, { align: 'right' });

  doc.setDrawColor(...navy);
  doc.setLineWidth(0.5);
  doc.line(margin, 22, pageW - margin, 22);

  // A. Report Information Bar
  let y = 26;
  doc.setFillColor(...lightBg);
  doc.setDrawColor(...border);
  doc.setLineWidth(0.25);
  doc.roundedRect(margin, y, contentW, 13, 1.5, 1.5, 'FD');

  const infoItems = [
    ['Customers', String(meta.customerCount)],
    ['Logical Pages', String(meta.logicalPages)],
    ['A4 Sheets Required', String(meta.physicalSheets)],
    ['Front Sides PDF', `${meta.frontPages} page${meta.frontPages === 1 ? '' : 's'}`],
    ['Back Sides PDF', `${meta.backPages} page${meta.backPages === 1 ? '' : 's'}`],
  ];
  const colStep = contentW / infoItems.length;
  infoItems.forEach(([lbl, val], idx) => {
    const cx = margin + idx * colStep + 3;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(...slate);
    doc.text(lbl.toUpperCase(), cx, y + 4.8);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...dark);
    doc.text(val, cx, y + 10);
  });

  y += 17;

  // Two-column upper section: Left = B. Printer Settings Table, Right = Step 1 & Step 3
  const leftW = 84;
  const rightX = margin + leftW + 6;
  const rightW = contentW - leftW - 6;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...navy);
  doc.text('Recommended Printer Settings', margin, y);

  autoTable(doc, {
    startY: y + 2.5,
    margin: { left: margin, right: pageW - margin - leftW },
    theme: 'grid',
    head: [['Setting', 'Recommended Value']],
    body: [
      ['Printer Model', 'Canon PIXMA G3020'],
      ['Paper Size / Type', 'A4 · Plain Paper'],
      ['Orientation', 'Landscape'],
      ['Pages per Sheet', '1'],
      ['Scale', 'Actual Size / 100%'],
      ['Page Order', 'Normal'],
      ['Two-Sided / Booklet', 'Off / Off'],
      ['Borderless / Copies', 'Off / 1'],
    ],
    styles: {
      font: 'helvetica',
      fontSize: 7.2,
      cellPadding: { top: 1.4, bottom: 1.4, left: 2, right: 2 },
      lineColor: border,
      lineWidth: 0.2,
      textColor: dark,
    },
    headStyles: {
      fillColor: navy,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.2,
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 36 },
      1: { cellWidth: leftW - 36 },
    },
  });

  // Right column: Step 1 & Step 3
  let ry = y;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...navy);
  doc.text('Step 1 — Print Front Sides', rightX, ry);
  ry += 4.2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...dark);
  doc.text(`Open: ${MANUAL_DUPLEX_FILENAMES.front}`, rightX, ry);
  ry += 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.3);
  doc.setTextColor(...slate);
  const step1Bullets = [
    `• Load ${meta.physicalSheets} blank A4 sheet${meta.physicalSheets === 1 ? '' : 's'} vertically (portrait) in the rear tray.`,
    '• Use the exact Recommended Printer Settings on the left.',
    '• Print all pages in Normal order.',
    '• Keep the printed sheets together; do not shuffle or reorder.',
    '• Allow ink to dry for 15–30 seconds before reinserting.',
  ];
  for (const b of step1Bullets) {
    const lines = doc.splitTextToSize(b, rightW) as string[];
    doc.text(lines, rightX, ry);
    ry += lines.length * 3.4;
  }

  ry += 3;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...navy);
  doc.text('Step 3 — Print Back Sides', rightX, ry);
  ry += 4.2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...dark);
  doc.text(`Open: ${MANUAL_DUPLEX_FILENAMES.back}`, rightX, ry);
  ry += 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.3);
  doc.setTextColor(...slate);
  const step3Bullets = [
    '• Keep identical printer settings (Landscape, 100%, Two-Sided Off).',
    '• Keep Page Order set to Normal.',
    '• Print all pages — both Front and Back PDFs use ascending sheet order.',
  ];
  for (const b of step3Bullets) {
    const lines = doc.splitTextToSize(b, rightW) as string[];
    doc.text(lines, rightX, ry);
    ry += lines.length * 3.4;
  }

  ry += 1.5;
  doc.setFillColor(...lightBg);
  doc.setDrawColor(...navy);
  doc.setLineWidth(0.3);
  doc.roundedRect(rightX, ry, rightW, 10, 1.2, 1.2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.setTextColor(...navy);
  const warnLines = doc.splitTextToSize(
    'NOTE: Both Front (1, 3, ...) and Back (2, 4, ...) PDFs use original ascending page order.',
    rightW - 4
  ) as string[];
  doc.text(warnLines, rightX + 2, ry + 4.2);

  // Move below upper section
  const tableEndY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 100;
  y = Math.max(tableEndY, ry + 11) + 6;

  // D. Step 2 — Reinsert Paper (Canon PIXMA G3020 Rear Tray Diagram)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...navy);
  doc.text('Step 2 — Reinsert Printed Stack Into Canon PIXMA G3020 Rear Tray', margin, y);
  y += 3.5;

  const box2H = 62;
  doc.setFillColor(...lightBg);
  doc.setDrawColor(...border);
  doc.setLineWidth(0.25);
  doc.roundedRect(margin, y, contentW, box2H, 1.5, 1.5, 'FD');

  // Left side diagram: Rear Paper Tray
  const diagX = margin + 8;
  const diagY = y + 8;
  // Rear tray support
  doc.setFillColor(226, 232, 240);
  doc.setDrawColor(100, 116, 139);
  doc.rect(diagX, diagY, 44, 34, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  doc.setTextColor(...slate);
  doc.text('REAR PAPER INPUT TRAY', diagX + 22, diagY - 2, { align: 'center' });

  // Paper stack inside tray (Portrait orientation, Blank side UP)
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...navy);
  doc.setLineWidth(0.4);
  doc.rect(diagX + 7, diagY + 4, 30, 38, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(...navy);
  doc.text('BLANK SIDE', diagX + 22, diagY + 15, { align: 'center' });
  doc.text('FACING UP', diagX + 22, diagY + 19, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6);
  doc.setTextColor(...slate);
  doc.text('(Printed side faces', diagX + 22, diagY + 24, { align: 'center' });
  doc.text('away / down)', diagX + 22, diagY + 27.5, { align: 'center' });

  // Feed arrow pointing down into printer
  doc.setDrawColor(5, 150, 105);
  doc.setLineWidth(0.7);
  doc.line(diagX + 22, diagY + 31, diagX + 22, diagY + 40);
  doc.line(diagX + 19.5, diagY + 37.5, diagX + 22, diagY + 40.5);
  doc.line(diagX + 24.5, diagY + 37.5, diagX + 22, diagY + 40.5);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.8);
  doc.setTextColor(5, 150, 105);
  doc.text('EDGE ENTERING FIRST', diagX + 22, diagY + 45.5, { align: 'center' });

  // Right side text for Step 2
  const s2TextX = diagX + 54;
  const s2TextW = contentW - 66;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.setTextColor(...dark);
  doc.text('Canon PIXMA G3020 Rear Tray Loading:', s2TextX, y + 9);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.3);
  doc.setTextColor(...slate);
  const s2Lines = [
    '1. Remove the printed stack from the output tray so Sheet 1 remains on top when reinserted (matching ascending Back Sides order 2, 4, 6...).',
    '2. Load the stack vertically (portrait) into the Rear Paper Tray with the BLANK SIDE FACING UP toward you (printed front sides facing down/away).',
    '3. Keep the top edge orientation consistent between front and back passes.',
  ];
  let s2Y = y + 14;
  for (const line of s2Lines) {
    const wrapped = doc.splitTextToSize(line, s2TextW) as string[];
    doc.text(wrapped, s2TextX, s2Y);
    s2Y += wrapped.length * 3.5 + 1.2;
  }

  // Verification Notice Box inside Step 2
  doc.setFillColor(...amberBg);
  doc.setDrawColor(...amberText);
  doc.setLineWidth(0.3);
  doc.roundedRect(s2TextX, s2Y + 1, s2TextW, 14, 1.2, 1.2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.8);
  doc.setTextColor(...amberText);
  const verifText = doc.splitTextToSize(
    'VERIFICATION REQUIRED: Reinsertion edge orientation should be confirmed with a quick 2-sheet test on your Canon PIXMA G3020 before printing a large report.',
    s2TextW - 4
  ) as string[];
  doc.text(verifText, s2TextX + 2, s2Y + 5);

  y += box2H + 6;

  // F. Step 4 — Assemble Booklet
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...navy);
  doc.text('Step 4 — Assemble, Fold & Staple Booklet', margin, y);
  y += 3.5;

  const box4H = 44;
  doc.setFillColor(...lightBg);
  doc.setDrawColor(...border);
  doc.setLineWidth(0.25);
  doc.roundedRect(margin, y, contentW, box4H, 1.5, 1.5, 'FD');

  // Fold & Staple vector diagram on left
  const fX = margin + 10;
  const fY = y + 8;
  // Outer sheet
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...navy);
  doc.setLineWidth(0.4);
  doc.rect(fX, fY, 44, 26, 'FD');
  // Inner sheet offset slightly
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.25);
  doc.rect(fX + 2.5, fY + 2.5, 39, 21, 'S');
  // Centre fold dashed line
  doc.setDrawColor(225, 29, 72);
  doc.setLineWidth(0.4);
  for (let dy = fY; dy < fY + 26; dy += 2.5) {
    doc.line(fX + 22, dy, fX + 22, Math.min(dy + 1.4, fY + 26));
  }
  // Staple marks along fold
  doc.setDrawColor(...dark);
  doc.setLineWidth(0.8);
  doc.line(fX + 22, fY + 6, fX + 22, fY + 9);
  doc.line(fX + 22, fY + 17, fX + 22, fY + 20);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.8);
  doc.setTextColor(225, 29, 72);
  doc.text('CENTRE FOLD + STAPLES', fX + 22, fY + 31, { align: 'center' });

  const s4TextX = fX + 52;
  const s4TextW = contentW - 66;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.setTextColor(...slate);
  const s4Lines = [
    '1. Keep the stack in exact printed order: Sheet 1 (Page 1 & Back Cover) sits on the outside; inner sheets sit inside.',
    '2. Fold the entire stack cleanly in half along the vertical centre line.',
    '3. Staple twice along the centre fold spine (or bind with a booklet stapler).',
    '4. Flip through pages 1 through ' + meta.logicalPages + ' to confirm continuous reading order.',
  ];
  let s4Y = y + 9;
  for (const line of s4Lines) {
    const wrapped = doc.splitTextToSize(line, s4TextW) as string[];
    doc.text(wrapped, s4TextX, s4Y);
    s4Y += wrapped.length * 3.5 + 1.2;
  }

  y += box4H + 5;

  // G. Footer Note
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7);
  doc.setTextColor(...slate);
  doc.text(
    'Note: This Printing Instructions PDF is a standalone reference guide. Do not insert it into either print batch.',
    margin,
    y
  );

  return new Uint8Array(doc.output('arraybuffer'));
}

/**
 * Packages Front Sides, Back Sides, and Printing Instructions PDFs into one ZIP archive.
 */
export function packageManualDuplexZip(params: {
  frontBytes: Uint8Array;
  backBytes: Uint8Array;
  instructionsBytes: Uint8Array;
}): Uint8Array {
  return zipSync(
    {
      [MANUAL_DUPLEX_FILENAMES.front]: params.frontBytes,
      [MANUAL_DUPLEX_FILENAMES.back]: params.backBytes,
      [MANUAL_DUPLEX_FILENAMES.instructions]: params.instructionsBytes,
    },
    { level: 6 }
  );
}

/**
 * Separate 2-sheet (4-physical-side) development/testing fixture for verifying
 * Canon PIXMA G3020 rear-tray paper orientation before printing full reports.
 * Never included in user-downloaded Recovery Report ZIP packages.
 */
export async function generateTwoSheetVerificationFixture(): Promise<{
  combinedBytes: Uint8Array;
  frontBytes: Uint8Array;
  backBytes: Uint8Array;
}> {
  const doc = new jsPDF('l', 'mm', 'a4'); // 297 × 210 mm
  const sides = [
    { sheet: 1, side: 'FRONT (Print First - Page 1 of 4)', left: 'Page 8 (Blank)', right: 'Page 1 (Cover)' },
    { sheet: 1, side: 'BACK (Print Second - Page 2 of 4)', left: 'Page 2', right: 'Page 7 (Blank)' },
    { sheet: 2, side: 'FRONT (Print First - Page 3 of 4)', left: 'Page 6', right: 'Page 3' },
    { sheet: 2, side: 'BACK (Print Second - Page 4 of 4)', left: 'Page 4', right: 'Page 5' },
  ];

  sides.forEach((s, idx) => {
    if (idx > 0) doc.addPage('a4', 'l');
    doc.setDrawColor(26, 39, 102);
    doc.setLineWidth(0.8);
    doc.rect(8, 8, 281, 194);
    doc.line(148.5, 8, 148.5, 202); // centre fold line

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(26, 39, 102);
    doc.text(`SHEET ${s.sheet} — ${s.side}`, 148.5, 24, { align: 'center' });

    // Large UP orientation arrow
    doc.setDrawColor(5, 150, 105);
    doc.setLineWidth(1.5);
    doc.line(148.5, 145, 148.5, 65);
    doc.line(138, 78, 148.5, 65);
    doc.line(159, 78, 148.5, 65);

    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text('TOP EDGE', 148.5, 58, { align: 'center' });
    doc.text('BOTTOM EDGE', 148.5, 158, { align: 'center' });
    doc.text(`LEFT HALF: ${s.left}`, 74, 105, { align: 'center' });
    doc.text(`RIGHT HALF: ${s.right}`, 223, 105, { align: 'center' });
  });

  const combinedBytes = new Uint8Array(doc.output('arraybuffer'));
  const split = await splitBookletForManualDuplex(combinedBytes);
  return {
    combinedBytes,
    frontBytes: split.frontBytes,
    backBytes: split.backBytes,
  };
}
