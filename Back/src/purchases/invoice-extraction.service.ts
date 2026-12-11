import {
  Injectable,
  BadRequestException,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { createWorker } from 'tesseract.js';
import {
  TextItem,
  groupTextItemsIntoLines,
  parseInvoiceLines,
  parseInvoicePages,
  parseVisionExtraction,
  extractInvoiceMeta,
  ParsedInvoiceLine,
} from './invoice-parser';

export interface InvoiceExtractionResult {
  source: 'pdf-text' | 'ocr' | 'vision-ai';
  confidence: number; // 0-100 orientativo
  pageCount: number;
  warnings: string[];
  invoiceNumber?: string;
  invoiceDate?: string;
  lines: ParsedInvoiceLine[];
  rawText: string;
}

const MAX_TEXT_PAGES = 10;
const MAX_OCR_PAGES = 5;
const OCR_RENDER_SCALE = 2.2;

@Injectable()
export class InvoiceExtractionService implements OnModuleDestroy {
  private readonly logger = new Logger(InvoiceExtractionService.name);
  private workerPromise: Promise<any> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private pendingOcrJobs = 0;
  private pdfjsModule: any = null;
  private standardFontDataUrl: string | null = null;

  async onModuleDestroy() {
    if (this.workerPromise) {
      try {
        const worker = await this.workerPromise;
        await worker.terminate();
      } catch {
        // nada que limpiar
      }
      this.workerPromise = null;
    }
  }

  async extract(file: {
    buffer: Buffer;
    mimetype: string;
    originalname: string;
  }): Promise<InvoiceExtractionResult> {
    const isPdf =
      file.mimetype === 'application/pdf' ||
      file.buffer.subarray(0, 4).toString() === '%PDF';
    const isImage =
      file.mimetype.startsWith('image/') ||
      /\.(png|jpe?g|webp)$/i.test(file.originalname || '');

    if (!isPdf && !isImage) {
      throw new BadRequestException(
        'Formato no soportado: subí un PDF o una foto (JPG, PNG o WEBP).',
      );
    }

    if (isPdf) {
      return this.extractFromPdf(file.buffer);
    }
    return this.extractFromImage(file.buffer);
  }

  /**
   * Prepara una foto para OCR: escala a un ancho útil, pasa a grises y
   * estira el contraste (las fotos de papel suelen venir lavadas/oscurecidas).
   * Ante cualquier falla de decodificación devuelve el buffer original.
   */
  private async preprocessImage(buffer: Buffer): Promise<Buffer> {
    try {
      const { createCanvas, loadImage } = await import('@napi-rs/canvas');
      const img: any = await loadImage(buffer as any);
      const srcW: number = img.width;
      const srcH: number = img.height;
      if (!srcW || !srcH) return buffer;

      let scale = 1;
      if (srcW < 1800) scale = Math.min(3, 1800 / srcW);
      const pixels = srcW * srcH * scale * scale;
      if (pixels > 16_000_000) scale *= Math.sqrt(16_000_000 / pixels);

      const w = Math.max(1, Math.round(srcW * scale));
      const h = Math.max(1, Math.round(srcH * scale));
      const canvas = createCanvas(w, h);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      const imageData = ctx.getImageData(0, 0, w, h);
      const data = imageData.data;
      const lum = new Uint8ClampedArray(w * h);
      let min = 255;
      let max = 0;
      for (let i = 0, j = 0; i < data.length; i += 4, j++) {
        const v = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
        lum[j] = v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const range = Math.max(1, max - min);
      for (let i = 0, j = 0; i < data.length; i += 4, j++) {
        const v = Math.round(((lum[j] - min) * 255) / range);
        data[i] = v;
        data[i + 1] = v;
        data[i + 2] = v;
        data[i + 3] = 255;
      }
      ctx.putImageData(imageData, 0, 0);
      return canvas.toBuffer('image/png');
    } catch {
      return buffer;
    }
  }

  private async extractFromPdf(
    buffer: Buffer,
  ): Promise<InvoiceExtractionResult> {
    const pdfjs = await this.loadPdfjs();
    let doc: any;
    try {
      doc = await pdfjs.getDocument({
        data: new Uint8Array(buffer),
        isEvalSupported: false,
        ...(this.standardFontDataUrl
          ? { standardFontDataUrl: this.standardFontDataUrl }
          : {}),
      }).promise;
    } catch {
      throw new BadRequestException('No se pudo leer el PDF. ¿Está dañado o protegido con contraseña?');
    }

    try {
      const pageCount: number = doc.numPages;
      const itemsByPage: TextItem[][] = [];
      const pagesToRead = Math.min(pageCount, MAX_TEXT_PAGES);

      for (let p = 1; p <= pagesToRead; p++) {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        const pageItems: TextItem[] = [];
        for (const item of content.items) {
          if (typeof item.str === 'string' && item.str.trim() !== '') {
            pageItems.push({
              text: item.str,
              x: item.transform[4] ?? 0,
              y: item.transform[5] ?? 0,
              page: p,
            });
          }
        }
        itemsByPage.push(pageItems);
        page.cleanup?.();
      }

      const linesPerPage = itemsByPage.map((pageItems) =>
        groupTextItemsIntoLines(pageItems),
      );
      let lines = linesPerPage.flat();
      const firstPass = parseInvoicePages(linesPerPage);
      let parsed = firstPass.rows;
      const warnings: string[] = [];
      let source: 'pdf-text' | 'ocr' | 'vision-ai' = 'pdf-text';
      let visionInvoiceNumber: string | undefined;
      let visionInvoiceDate: string | undefined;
      let confidence = 90;

      if (pageCount > MAX_TEXT_PAGES) {
        warnings.push(`Se procesaron las primeras ${MAX_TEXT_PAGES} páginas.`);
      }
      if (firstPass.duplicatePages > 0) {
        warnings.push(
          `Se omitieron ${firstPass.duplicatePages} página(s) duplicada(s) con el mismo contenido (ORIGINAL/DUPLICADO).`,
        );
      }

      if (parsed.length === 0) {
        // PDF escaneado sin capa de texto: renderizar páginas y OCR (primeras 5).
        const ocr = await this.ocrPdfPages(doc, Math.min(pageCount, MAX_OCR_PAGES));
        warnings.push(...ocr.warnings);
        if (pageCount > MAX_OCR_PAGES) {
          warnings.push(
            `El documento tiene ${pageCount} páginas: se procesaron las primeras ${MAX_OCR_PAGES}.`,
          );
        }
        if (ocr.text.trim()) {
          lines = [...lines, ...ocr.lines];
          const ocrParsed = parseInvoicePages(ocr.pagesLines);
          parsed = ocrParsed.rows;
          if (ocrParsed.duplicatePages > 0) {
            warnings.push(
              `Se omitieron ${ocrParsed.duplicatePages} página(s) duplicada(s) con el mismo contenido (ORIGINAL/DUPLICADO).`,
            );
          }
          source = 'ocr';
          confidence = Math.round(ocr.confidence);
          warnings.push('El PDF no tenía texto legible: se aplicó OCR a las páginas.');
        }

        // TESTEO: si el OCR no leyó renglones y la visión AI está habilitada,
        // probar con las imágenes ya renderizadas (máx. 3 páginas).
        if (parsed.length === 0 && this.isVisionEnabled()) {
          const pageImages = ocr.pageImages.filter(
            (img): img is Buffer => !!img,
          ).slice(0, 3);
          const perPage: ParsedInvoiceLine[][] = [];
          const confidences: number[] = [];
          for (const img of pageImages) {
            const vision = await this.extractWithVision(img, 'image/png');
            if (vision && vision.lines.length > 0) {
              perPage.push(vision.lines);
              confidences.push(vision.confidence);
              visionInvoiceNumber ??= vision.invoiceNumber;
              visionInvoiceDate ??= vision.invoiceDate;
            }
          }
          if (perPage.length > 0) {
            const deduped: ParsedInvoiceLine[] = [];
            let prevKey = '';
            for (const rows of perPage) {
              const key = JSON.stringify(rows);
              if (rows.length > 0 && key === prevKey) continue;
              deduped.push(...rows);
              if (rows.length > 0) prevKey = key;
            }
            if (deduped.length > 0) {
              parsed = deduped;
              source = 'vision-ai';
              confidence = Math.round(
                confidences.reduce((a, b) => a + b, 0) / confidences.length,
              );
              warnings.push(
                'OCR sin resultados: extracción de prueba con visión AI; revisá cada renglón contra el PDF.',
              );
            }
          }
        }
      }

      if (parsed.length === 0) {
        warnings.push(
          'No se detectaron renglones con números (descripción, cantidad, precio). Revisá el texto extraído y cargá las líneas a mano.',
        );
        if (source === 'pdf-text') confidence = 50;
      }

      const meta = extractInvoiceMeta(lines);
      if (visionInvoiceNumber) meta.invoiceNumber = visionInvoiceNumber;
      if (visionInvoiceDate) meta.invoiceDate = visionInvoiceDate;
      return {
        source,
        confidence,
        pageCount,
        warnings,
        invoiceNumber: meta.invoiceNumber,
        invoiceDate: meta.invoiceDate,
        lines: parsed,
        rawText: lines.join('\n').slice(0, 10000),
      };
    } finally {
      await doc.destroy?.().catch(() => undefined);
    }
  }

  private async ocrPdfPages(
    doc: any,
    maxPages: number,
  ): Promise<{
    text: string;
    lines: string[];
    pagesLines: string[][];
    pageImages: (Buffer | null)[];
    confidence: number;
    warnings: string[];
  }> {
    const { createCanvas } = await import('@napi-rs/canvas');
    const allLines: string[] = [];
    const pagesLines: string[][] = [];
    const pageImages: (Buffer | null)[] = [];
    const confidences: number[] = [];
    const warnings: string[] = [];

    for (let p = 1; p <= maxPages; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: OCR_RENDER_SCALE });
      // Cota de píxeles renderizados: el page box lo controla el documento.
      if (viewport.width * viewport.height > 25_000_000) {
        warnings.push(`Se omitió el OCR de la página ${p} por tamaño excesivo.`);
        pagesLines.push([]);
        pageImages.push(null);
        page.cleanup?.();
        continue;
      }
      const canvas = createCanvas(
        Math.ceil(viewport.width),
        Math.ceil(viewport.height),
      );
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      page.cleanup?.();

      const png = canvas.toBuffer('image/png');
      pageImages.push(png);
      const result = await this.recognize(png);
      confidences.push(result.confidence);
      const pageLines = result.text
        .split('\n')
        .map((l: string) => l.trim())
        .filter(Boolean);
      pagesLines.push(pageLines);
      allLines.push(...pageLines);
    }

    return {
      text: allLines.join('\n'),
      lines: allLines,
      pagesLines,
      pageImages,
      confidence: confidences.length
        ? confidences.reduce((a, b) => a + b, 0) / confidences.length
        : 0,
      warnings,
    };
  }

  private async extractFromImage(
    buffer: Buffer,
  ): Promise<InvoiceExtractionResult> {
    const prepared = await this.preprocessImage(buffer);
    const correctionAngle = await this.estimateSkewAngle(prepared);
    const corrected =
      Math.abs(correctionAngle) > 0.3
        ? await this.rotateImage(prepared, correctionAngle)
        : prepared;

    // Camino de TESTEO (apagado por defecto): visión AI externa si está
    // habilitado por env y hay API key. Si responde líneas, se usa eso;
    // si falla o viene vacío, se sigue el camino OCR normal.
    if (this.isVisionEnabled()) {
      const vision = await this.extractWithVision(corrected, 'image/png');
      if (vision && vision.lines.length > 0) {
        const visionWarnings: string[] = [
          'Extracción de prueba con visión AI: revisá cada renglón contra la imagen antes de confirmar.',
        ];
        if (Math.abs(correctionAngle) > 0.3) {
          visionWarnings.push(
            `Se corrigió la inclinación de la foto (${correctionAngle.toFixed(1)}°).`,
          );
        }
        return {
          source: 'vision-ai',
          confidence: vision.confidence,
          pageCount: 1,
          warnings: visionWarnings,
          invoiceNumber: vision.invoiceNumber,
          invoiceDate: vision.invoiceDate,
          lines: vision.lines,
          rawText: vision.lines
            .map(
              (l) =>
                `${l.code ? `${l.code} ` : ''}${l.description} ${l.quantity} ${l.unitPurchasePrice}`,
            )
            .join('\n'),
        };
      }
    }

    const result = await this.recognize(corrected);
    const lines = result.text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const parsed = parseInvoiceLines(lines);
    const meta = extractInvoiceMeta(lines);
    const warnings: string[] = [];
    if (Math.abs(correctionAngle) > 0.3) {
      warnings.push(
        `Se corrigió la inclinación de la foto (${correctionAngle.toFixed(1)}°).`,
      );
    }

    if (parsed.length === 0) {
      warnings.push(
        'No se detectaron renglones con números (descripción, cantidad, precio). Revisá el texto extraído y cargá las líneas a mano.',
      );
    }

    return {
      source: 'ocr',
      confidence: Math.round(result.confidence),
      pageCount: 1,
      warnings,
      invoiceNumber: meta.invoiceNumber,
      invoiceDate: meta.invoiceDate,
      lines: parsed,
      rawText: lines.join('\n').slice(0, 10000),
    };
  }

  /**
   * Estima el ángulo de inclinación por perfil de proyección horizontal:
   * busca la rotación que maximiza la suma de cuadrados de los píxeles oscuros
   * por fila (las líneas de texto alineadas concentran píxeles en pocas filas).
   * Devuelve el ángulo de corrección a aplicar con rotate().
   */
  private async estimateSkewAngle(buffer: Buffer): Promise<number> {
    try {
      const { createCanvas, loadImage } = await import('@napi-rs/canvas');
      const img: any = await loadImage(buffer as any);
      if (!img.width || !img.height) return 0;

      const scale = Math.min(1, 700 / img.width);
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = createCanvas(w, h);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;

      const points: number[] = [];
      for (let y = 0; y < h; y += 2) {
        for (let x = 0; x < w; x += 2) {
          const i = (y * w + x) * 4;
          const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          if (lum < 160) points.push(x, y);
        }
      }
      if (points.length < 500) return 0;

      const score = (deg: number) => {
        const a = (deg * Math.PI) / 180;
        const sin = Math.sin(a);
        const cos = Math.cos(a);
        const bins = new Map<number, number>();
        for (let p = 0; p < points.length; p += 2) {
          const bin = Math.round((sin * points[p] + cos * points[p + 1]) / 3);
          bins.set(bin, (bins.get(bin) || 0) + 1);
        }
        let total = 0;
        for (const c of bins.values()) total += c * c;
        return total;
      };

      let bestDeg = 0;
      let bestScore = -1;
      for (let d = -20; d <= 20; d += 1) {
        const s = score(d);
        if (s > bestScore) {
          bestScore = s;
          bestDeg = d;
        }
      }
      for (let d = bestDeg - 1; d <= bestDeg + 1; d += 0.25) {
        const s = score(d);
        if (s > bestScore) {
          bestScore = s;
          bestDeg = d;
        }
      }
      return bestDeg;
    } catch {
      return 0;
    }
  }

  private async rotateImage(buffer: Buffer, angleDeg: number): Promise<Buffer> {
    try {
      const { createCanvas, loadImage } = await import('@napi-rs/canvas');
      const img: any = await loadImage(buffer as any);
      if (!img.width || !img.height) return buffer;
      const diag = Math.ceil(Math.hypot(img.width, img.height));
      const canvas = createCanvas(diag, diag);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, diag, diag);
      ctx.translate(diag / 2, diag / 2);
      ctx.rotate((angleDeg * Math.PI) / 180);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      return canvas.toBuffer('image/png');
    } catch {
      return buffer;
    }
  }

  private isVisionEnabled(): boolean {
    return (
      process.env.INVOICE_VISION_ENABLED === 'true' &&
      !!process.env.OPENCODE_GO_API_KEY
    );
  }

  /**
   * TESTEO: manda la imagen a un modelo de visión externo (OpenCode Go,
   * OpenAI-compatible) y valida la respuesta. Nunca loguea la API key.
   * Devuelve null ante cualquier falla: el llamador sigue con OCR.
   */
  private async extractWithVision(
    image: Buffer,
    mimeType: string,
  ): Promise<ReturnType<typeof parseVisionExtraction>> {
    const apiKey = process.env.OPENCODE_GO_API_KEY;
    if (!apiKey) return null;
    const model = process.env.OPENCODE_GO_VISION_MODEL || 'muse-ember-1.1-free';
    const base = (
      process.env.OPENCODE_GO_BASE_URL || 'https://opencode.ai/zen/go/v1'
    ).replace(/\/$/, '');

    const prompt = `Extraé los renglones del detalle de esta factura de compra. Devolvé SOLO JSON válido, sin markdown ni explicaciones, con esta forma exacta:
{"invoiceNumber": string|null, "invoiceDate": "AAAA-MM-DD"|null, "confidence": numero 0-100, "lines": [{"code": string|null, "description": string, "quantity": numero entero, "unitPurchasePrice": numero, "subtotal": numero|null}]}
Reglas:
- Una entrada por cada fila del detalle. La primera columna puede ser un código numérico largo (EAN): en ese caso ponelo en "code" y NO lo incluyas en "description".
- "description" es el texto del producto tal cual se lee.
- "quantity" es la columna Cantidad (si hay columnas Remitida/Disponible, ignorarlas).
- Montos en pesos, como números JSON sin separadores de miles ni símbolo $ (ejemplo: 15990.00).
- Ignorá encabezados, totales, subtotales, descuentos e impuestos como si fueran líneas.
- Ignorá anotaciones a mano y marcas sobre el papel.
- No inventes filas ni valores que no se vean.`;

    try {
      const response = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          // El gateway Go exige sesión por request (si no: HTTP 400 MissingSessionID).
          'x-opencode-session': randomUUID(),
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:${mimeType};base64,${image.toString('base64')}`,
                  },
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        let detail = '';
        try {
          const parsedErr = JSON.parse(errText);
          detail = String(parsedErr?.error?.message || parsedErr?.message || '').slice(0, 200);
        } catch {
          detail = errText.slice(0, 200);
        }
        this.logger.warn(
          `Visión AI (testeo) respondió HTTP ${response.status}${detail ? `: ${detail}` : ''}; se sigue con OCR.`,
        );
        return null;
      }
      const data: any = await response.json().catch(() => null);
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string') return null;
      return parseVisionExtraction(content);
    } catch {
      this.logger.warn('Visión AI (testeo) falló; se sigue con OCR.');
      return null;
    }
  }

  private async loadPdfjs(): Promise<any> {
    if (this.pdfjsModule) return this.pdfjsModule;
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    try {
      const workerPath = join(
        process.cwd(),
        'node_modules',
        'pdfjs-dist',
        'legacy',
        'build',
        'pdf.worker.mjs',
      );
      pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
      const fontsPath = join(
        process.cwd(),
        'node_modules',
        'pdfjs-dist',
        'standard_fonts',
      );
      this.standardFontDataUrl = pathToFileURL(fontsPath).href + '/';
    } catch {
      // En Node el build legacy puede operar sin workerSrc.
    }
    this.pdfjsModule = pdfjs;
    return pdfjs;
  }

  private getWorker(): Promise<any> {
    if (!this.workerPromise) {
      this.workerPromise = (createWorker(
        'spa' as any,
        1 as any,
        {
          cachePath: join(tmpdir(), 'lubenergy-ocr'),
          cacheMethod: 'write',
          logger: () => undefined,
        } as any,
      ) as Promise<any>).then(async (worker) => {
        try {
          // Modo bloque uniforme de texto (tablas) + preservar espacios entre columnas.
          await worker.setParameters({
            tessedit_pageseg_mode: '6',
            preserve_interword_spaces: '1',
          });
        } catch {
          // si la versión no expone setParameters, sigue con defaults
        }
        return worker;
      });
      this.workerPromise.catch(() => {
        this.workerPromise = null;
      });
    }
    return this.workerPromise;
  }

  private async recognize(
    image: Buffer | Uint8Array,
  ): Promise<{ text: string; confidence: number }> {
    if (this.pendingOcrJobs >= 3) {
      throw new BadRequestException(
        'El lector de facturas está ocupado: reintentá en unos segundos.',
      );
    }
    this.pendingOcrJobs++;
    const job = this.queue.then(async () => {
      const worker = await this.getWorker();
      const { data } = await worker.recognize(image as any);
      return {
        text: data.text as string,
        confidence: (data.confidence as number) ?? 0,
      };
    });
    const decrement = () => {
      this.pendingOcrJobs--;
    };
    job.then(decrement, decrement);
    // Serializar: un solo worker, los jobs van en cola (acotada).
    this.queue = job.catch(() => undefined);
    return job;
  }
}
