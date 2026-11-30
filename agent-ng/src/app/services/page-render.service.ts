import { Injectable } from '@angular/core';

// A page image in the units of KE's LOC boxes, so highlight boxes can be drawn on it as they are.
export interface PageImage {
  id: string;
  blob: Blob;
  width: number;
  height: number;
}

// KE reports PDF boxes in 96-dpi units (PDF points x 4/3).
const KE_UNITS_PER_POINT = 96 / 72;
// PDF pages are drawn at twice the box units so they stay sharp when zoomed.
const PDF_SHARPNESS = 2;
const MAX_PAGES = 30;

// Turns an uploaded PDF or image into page images in the panel (pdf.js for PDFs; no server rendition).
@Injectable({ providedIn: 'root' })
export class PageRenderService {
  private pdfjs?: Promise<typeof import('pdfjs-dist')>;

  canPreview(file: File): boolean {
    return isPdf(file) || /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(file.type);
  }

  async pages(file: File, image: { width: number; height: number } | null): Promise<PageImage[]> {
    if (isPdf(file)) return this.pdfPages(file, KE_UNITS_PER_POINT * PDF_SHARPNESS, MAX_PAGES);
    if (!this.canPreview(file)) return [];
    let size = image;
    if (!size) {
      const bitmap = await createImageBitmap(file);
      size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
    }
    return [{ id: 'p1', blob: file, width: size.width, height: size.height }];
  }

  // Object URL of a small first-page image, or null when the file can't be previewed. Revoke it when done.
  async thumbnail(file: File): Promise<string | null> {
    if (!this.canPreview(file)) return null;
    if (!isPdf(file)) return URL.createObjectURL(file);
    const [first] = await this.pdfPages(file, 0.5, 1);
    return first ? URL.createObjectURL(first.blob) : null;
  }

  private lib(): Promise<typeof import('pdfjs-dist')> {
    return (this.pdfjs ??= import('pdfjs-dist').then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.mjs';
      return pdfjs;
    }));
  }

  private async pdfPages(file: File, scale: number, maxPages: number): Promise<PageImage[]> {
    const pdfjs = await this.lib();
    // No WebAssembly: the extension's content security policy doesn't allow it.
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), useWasm: false });
    const doc = await task.promise;
    try {
      const pages: PageImage[] = [];
      for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
        const page = await doc.getPage(n);
        const units = page.getViewport({ scale: KE_UNITS_PER_POINT });
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        const blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not draw the page.'))), 'image/png'),
        );
        pages.push({ id: `p${n}`, blob, width: units.width, height: units.height });
      }
      return pages;
    } finally {
      void task.destroy();
    }
  }
}

function isPdf(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}
