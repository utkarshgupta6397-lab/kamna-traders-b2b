import { PDFDocument } from 'pdf-lib';

export interface BookletSheetSide {
  sheetNumber: number;
  side: 'front' | 'back';
  /** 1-indexed logical page number, or null for a blank padding page */
  leftPage: number | null;
  /** 1-indexed logical page number, or null for a blank padding page */
  rightPage: number | null;
}

export interface BookletImpositionResult {
  pdfBytes: Uint8Array;
  logicalPages: number;
  paddedPages: number;
  physicalSheets: number;
  sheets: BookletSheetSide[];
}

// A4 Landscape in PDF points (297mm × 210mm)
const A4_LANDSCAPE_W = 841.89;
const A4_LANDSCAPE_H = 595.28;

/**
 * Computes generic saddle-stitch / centre-fold booklet imposition pairs
 * for any logical page count, padding to a multiple of 4.
 */
export function computeBookletImpositionSheets(
  logicalPageCount: number
): {
  paddedPages: number;
  physicalSheets: number;
  sheets: BookletSheetSide[];
} {
  const safeCount = Math.max(1, Math.floor(logicalPageCount));
  const paddedPages = Math.ceil(safeCount / 4) * 4;
  const physicalSheets = paddedPages / 4;
  const sheets: BookletSheetSide[] = [];

  const toPageOrNull = (p: number) => (p <= logicalPageCount ? p : null);

  for (let s = 0; s < physicalSheets; s++) {
    const frontLeft = paddedPages - 2 * s;
    const frontRight = 2 * s + 1;
    const backLeft = 2 * s + 2;
    const backRight = paddedPages - 2 * s - 1;

    sheets.push({
      sheetNumber: s + 1,
      side: 'front',
      leftPage: toPageOrNull(frontLeft),
      rightPage: toPageOrNull(frontRight),
    });
    sheets.push({
      sheetNumber: s + 1,
      side: 'back',
      leftPage: toPageOrNull(backLeft),
      rightPage: toPageOrNull(backRight),
    });
  }

  return { paddedPages, physicalSheets, sheets };
}

/**
 * Imposes a logical portrait PDF into a print-ready A4 Landscape
 * centre-fold booklet PDF, preserving vector graphics and selectable text.
 */
export async function imposePdfAsBooklet(
  logicalPdfBytes: Uint8Array | ArrayBuffer
): Promise<BookletImpositionResult> {
  const srcDoc = await PDFDocument.load(logicalPdfBytes);
  const srcPages = srcDoc.getPages();
  const logicalPages = srcPages.length;

  const { paddedPages, physicalSheets, sheets } =
    computeBookletImpositionSheets(logicalPages);

  const outDoc = await PDFDocument.create();
  const embeddedPages = await outDoc.embedPages(srcPages);

  const halfW = A4_LANDSCAPE_W / 2;

  for (const sheetSide of sheets) {
    const outPage = outDoc.addPage([A4_LANDSCAPE_W, A4_LANDSCAPE_H]);

    const drawHalf = (logicalNum: number | null, slotX: number) => {
      if (logicalNum === null) return;
      const embedded = embeddedPages[logicalNum - 1];
      if (!embedded) return;

      const scale = Math.min(halfW / embedded.width, A4_LANDSCAPE_H / embedded.height);
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;
      const x = slotX + (halfW - drawW) / 2;
      const y = (A4_LANDSCAPE_H - drawH) / 2;

      outPage.drawPage(embedded, {
        x,
        y,
        width: drawW,
        height: drawH,
      });
    };

    drawHalf(sheetSide.leftPage, 0);
    drawHalf(sheetSide.rightPage, halfW);
  }

  const pdfBytes = await outDoc.save();
  return {
    pdfBytes,
    logicalPages,
    paddedPages,
    physicalSheets,
    sheets,
  };
}
