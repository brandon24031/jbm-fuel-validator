/**
 * Positional text extraction from PDF pages using pdf.js.
 * Coordinates are PDF user space: x grows right, y grows UP.
 */
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

export interface TextItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageText {
  pageNumber: number;
  items: TextItem[];
  /** false when the page has no text layer (scanned image) -> OCR path */
  hasText: boolean;
}

export async function extractPdfText(data: Uint8Array): Promise<PageText[]> {
  // pdf.js may transfer/detach the buffer it is given; always pass a copy.
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const pages: PageText[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const raw of content.items) {
        if (!("str" in raw)) continue;
        const str = raw.str.replace(/\s+/g, " ").trim();
        if (!str) continue;
        items.push({ str, x: raw.transform[4] as number, y: raw.transform[5] as number, w: raw.width, h: raw.height });
      }
      pages.push({ pageNumber: p, items, hasText: items.length > 0 });
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
