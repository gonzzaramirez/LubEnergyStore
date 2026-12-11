export interface TextItem {
  text: string;
  x: number;
  y: number;
  page: number;
}

export interface ParsedInvoiceLine {
  code?: string;
  description: string;
  quantity: number;
  unitPurchasePrice: number;
  subtotal: number | null;
}

export interface InvoiceMeta {
  invoiceNumber?: string;
  invoiceDate?: string; // ISO yyyy-mm-dd
}

/**
 * Parsea montos en formato es-AR a pesos enteros.
 * - "1.500" -> 1500 (punto = miles)
 * - "1.234,56" -> 1235 (coma = decimal, redondea)
 * - "1500" -> 1500
 */
export function parseAmountToPesos(raw: string): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[$\s]/g, '');
  if (!/^[\d.,]+$/.test(cleaned)) return null;

  let value: number;
  if (cleaned.includes(',')) {
    value = parseFloat(cleaned.replace(/\./g, '').replace(',', '.'));
  } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    value = parseInt(cleaned.replace(/\./g, ''), 10);
  } else {
    value = parseFloat(cleaned);
  }

  if (Number.isNaN(value) || value < 0) return null;
  return Math.round(value);
}

/**
 * Agrupa los items de texto de pdf.js en líneas, usando la coordenada Y
 * (misma página y Y cercano = misma línea), ordenando cada línea por X.
 */
export function groupTextItemsIntoLines(items: TextItem[]): string[] {
  if (items.length === 0) return [];

  const sorted = [...items].sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    if (Math.abs(a.y - b.y) > 0.01) return b.y - a.y;
    return a.x - b.x;
  });

  const lines: string[] = [];
  let current: TextItem[] = [sorted[0]];

  const flush = () => {
    const text = current
      .sort((a, b) => a.x - b.x)
      .map((i) => i.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) lines.push(text);
  };

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i];
    const ref = current[0];
    if (item.page !== ref.page || Math.abs(item.y - ref.y) > 3) {
      flush();
      current = [item];
    } else {
      current.push(item);
    }
  }
  flush();

  return lines;
}

const NUMERIC_TOKEN = /^\$?\d[\d.,]*%?$/;
const SKIP_DESCRIPTION = /^(total|subtotal|iva|saldo|impuesto)/i;
const HEADER_LINE =
  /cantidad|descripci|c[óo]digo|factura|comprobante|raz[oó]n social|domicilio|cuenta corriente|pedido|vendedor|localidad|email|ingreso/i;

function trailingNumericCount(line: string): number {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  let count = 0;
  while (count < tokens.length) {
    const token = tokens[tokens.length - 1 - count];
    if (!NUMERIC_TOKEN.test(token) && token !== '$') break;
    count++;
  }
  return count;
}

/**
 * Separa un código inicial tipo EAN (8-14 dígitos) de la descripción,
 * para no contaminar el matching por nombre y poder matchear por SKU.
 */
function splitLeadingCode(tokens: string[]): { code?: string; description: string } {
  if (tokens.length > 1 && /^\d{8,14}$/.test(tokens[0])) {
    return { code: tokens[0], description: tokens.slice(1).join(' ').trim() };
  }
  return { description: tokens.join(' ').trim() };
}

function isIntegerToken(token: string): boolean {
  return /^\d+$/.test(token);
}

/**
 * Parsea los renglones de una factura a partir de líneas de texto.
 * Formatos soportados (números al final de la línea, formato es-AR):
 * - "DESCRIPCION cantidad precioUnitario subtotal"
 * - "DESCRIPCION cantidad precioUnitario"
 * Es una ayuda previa a la revisión humana: ante la duda devuelve menos
 * renglones y el operador completa a mano.
 */
export function parseInvoiceLines(rawLines: string[]): ParsedInvoiceLine[] {
  const rows: ParsedInvoiceLine[] = [];

  // Une una descripción partida en dos líneas: si una línea no tiene números
  // al final y la siguiente sí, son la misma fila (salvo encabezados de tabla).
  const mergedLines: string[] = [];
  for (const raw of rawLines) {
    const line = raw.trim();
    const prev = mergedLines[mergedLines.length - 1];
    if (
      prev !== undefined &&
      trailingNumericCount(prev) === 0 &&
      trailingNumericCount(line) >= 1 &&
      !HEADER_LINE.test(prev)
    ) {
      mergedLines[mergedLines.length - 1] = `${prev} ${line}`;
    } else {
      mergedLines.push(line);
    }
  }

  for (const rawLine of mergedLines) {
    const line = rawLine.trim();
    if (!line) continue;

    const tokens = line.split(/\s+/);

    // Cantidad de tokens numéricos al final de la línea. Se tolera el "$"
    // como token suelto entre números (p. ej. "2 $ 1500 $ 3000").
    let trailing = 0;
    while (trailing < tokens.length) {
      const token = tokens[tokens.length - 1 - trailing];
      if (!NUMERIC_TOKEN.test(token) && token !== '$') break;
      trailing++;
    }

    const numericTokens = tokens
      .slice(tokens.length - trailing)
      .filter((t) => t !== '$');

    // Formato cantidad adelante (p. ej. DisFit): "2 Un DESCRIPCION precio total"
    // o "2 DESCRIPCION precio total". La unidad es opcional y de una palabra corta.
    const UNIT_WORDS = new Set([
      'un', 'par', 'ud', 'uds', 'unidad', 'unidades', 'caja', 'cajas', 'kg', 'g', 'gr',
      'l', 'lt', 'litro', 'litros', 'ml', 'paquete', 'bolsa', 'sobre', 'docena', 'juego',
    ]);
    if (
      numericTokens.length >= 1 &&
      numericTokens.length <= 2 &&
      isIntegerToken(tokens[0])
    ) {
      const second = (tokens[1] || '').toLowerCase().replace(/\.$/, '');
      const descStart = UNIT_WORDS.has(second) ? 2 : 1;
      const leadDescription = tokens
        .slice(descStart, tokens.length - trailing)
        .join(' ')
        .trim();
      if (leadDescription.length >= 3 && !SKIP_DESCRIPTION.test(leadDescription)) {
        const quantity = parseInt(tokens[0], 10);
        // Con dos números atrás el orden es precio unitario, total.
        const unitPurchasePrice = parseAmountToPesos(numericTokens[0]);
        const subtotal =
          numericTokens.length === 2 ? parseAmountToPesos(numericTokens[1]) : null;
        if (quantity >= 1 && unitPurchasePrice != null && unitPurchasePrice > 0) {
          rows.push({ description: leadDescription, quantity, unitPurchasePrice, subtotal });
          continue;
        }
      }
    }

    // Formato 5 columnas numéricas (p. ej. Fresh): código, descripción,
    // cantidad, remitida, disponible, precio unitario, total. La cantidad
    // es el quinto número desde el final (los dos últimos son los precios).
    if (numericTokens.length >= 5) {
      const qtyToken = numericTokens[numericTokens.length - 5];
      const unitToken = numericTokens[numericTokens.length - 2];
      const totalToken = numericTokens[numericTokens.length - 1];
      if (isIntegerToken(qtyToken)) {
        const { code, description } = splitLeadingCode(
          tokens.slice(0, tokens.length - trailing),
        );
        const quantity = parseInt(qtyToken, 10);
        const unitPurchasePrice = parseAmountToPesos(unitToken);
        const subtotal = parseAmountToPesos(totalToken);
        if (
          description.length >= 3 &&
          !SKIP_DESCRIPTION.test(description) &&
          quantity >= 1 &&
          unitPurchasePrice != null &&
          unitPurchasePrice > 0 &&
          subtotal != null
        ) {
          rows.push({ code, description, quantity, unitPurchasePrice, subtotal });
          continue;
        }
      }
    }

    if (numericTokens.length < 2) {
      // Posible continuación de la descripción anterior (empieza en minúscula).
      if (rows.length > 0 && /^[a-záéíóúñü]/.test(line)) {
        rows[rows.length - 1].description += ` ${line}`;
      }
      continue;
    }

    const take = Math.min(numericTokens.length, 3);
    const numberTokens = numericTokens.slice(numericTokens.length - take);
    const { code, description } = splitLeadingCode(
      tokens.slice(0, tokens.length - trailing),
    );

    if (description.length < 3 || SKIP_DESCRIPTION.test(description)) continue;

    if (take === 3) {
      const [qtyToken, unitToken, subtotalToken] = numberTokens;
      if (!isIntegerToken(qtyToken)) continue;
      const quantity = parseInt(qtyToken, 10);
      const unitPurchasePrice = parseAmountToPesos(unitToken);
      const subtotal = parseAmountToPesos(subtotalToken);
      if (quantity < 1 || unitPurchasePrice == null || unitPurchasePrice <= 0 || subtotal == null) {
        continue;
      }
      rows.push({ code, description, quantity, unitPurchasePrice, subtotal });
    } else {
      const [qtyToken, unitToken] = numberTokens;
      if (!isIntegerToken(qtyToken)) continue;
      const quantity = parseInt(qtyToken, 10);
      const unitPurchasePrice = parseAmountToPesos(unitToken);
      if (quantity < 1 || unitPurchasePrice == null || unitPurchasePrice <= 0) continue;
      rows.push({ code, description, quantity, unitPurchasePrice, subtotal: null });
    }
  }

  return rows;
}

/**
 * Parsea páginas por separado y omite páginas consecutivas duplicadas
 * (muchos comprobantes traen ORIGINAL + DUPLICADO con idéntico contenido).
 */
export function parseInvoicePages(pages: string[][]): {
  rows: ParsedInvoiceLine[];
  duplicatePages: number;
} {
  const rows: ParsedInvoiceLine[] = [];
  let duplicatePages = 0;
  let previousKey = '';

  for (const pageLines of pages) {
    const pageRows = parseInvoiceLines(pageLines);
    const key = JSON.stringify(pageRows);
    if (pageRows.length > 0 && key === previousKey) {
      duplicatePages++;
      continue;
    }
    rows.push(...pageRows);
    if (pageRows.length > 0) previousKey = key;
  }

  return { rows, duplicatePages };
}

export function extractInvoiceMeta(lines: string[]): InvoiceMeta {
  const text = lines.join('\n');
  const meta: InvoiceMeta = {};

  const numberMatch = text.match(
    /(?:factura|comprobante|fc\.?)\s*[A-Z]?\s*(?:nro\.?|n°|no\.?)?\s*([0-9]{4,5}-[0-9]{6,10}|[0-9]{8,})/i,
  );
  if (numberMatch) {
    meta.invoiceNumber = numberMatch[1];
  } else {
    // Fallback: "N°: 00231777" en comprobantes sin letra de factura.
    const fallback = text.match(/n[°º]\s*:?\s*(\d{6,})/i);
    if (fallback) {
      meta.invoiceNumber = fallback[1];
    }
  }

  const dateRegex = /(\d{2})[\/-](\d{2})[\/-](\d{4})/;
  const labeled = text.match(/fecha\s*:?\s*(\d{2})[\/-](\d{2})[\/-](\d{4})/i);
  const any = labeled ?? text.match(dateRegex);
  if (any) {
    const [, dd, mm, yyyy] = any;
    const day = parseInt(dd, 10);
    const month = parseInt(mm, 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      meta.invoiceDate = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    }
  }

  return meta;
}

export interface VisionExtraction {
  invoiceNumber?: string;
  invoiceDate?: string;
  confidence: number;
  lines: ParsedInvoiceLine[];
}

/**
 * Valida la respuesta JSON de un modelo de visión (camino de testeo).
 * Tolera fences de markdown; descarta filas inválidas; null si no queda nada usable.
 */
export function parseVisionExtraction(content: string): VisionExtraction | null {
  if (!content || typeof content !== 'string') return null;
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();

  let raw: unknown;
  try {
    raw = JSON.parse(cleaned);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.lines)) return null;

  const lines: ParsedInvoiceLine[] = [];
  for (const item of obj.lines) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const description =
      typeof row.description === 'string' ? row.description.trim() : '';
    const quantity =
      typeof row.quantity === 'number' ? Math.round(row.quantity) : NaN;
    const unit =
      typeof row.unitPurchasePrice === 'number'
        ? Math.round(row.unitPurchasePrice)
        : NaN;
    if (description.length < 3 || !(quantity >= 1) || !(unit > 0)) continue;

    const code =
      typeof row.code === 'string' && /^\d{6,14}$/.test(row.code.trim())
        ? row.code.trim()
        : undefined;
    const subtotal =
      typeof row.subtotal === 'number' && Number.isFinite(row.subtotal)
        ? Math.round(row.subtotal)
        : null;
    lines.push({ code, description, quantity, unitPurchasePrice: unit, subtotal });
  }
  if (lines.length === 0) return null;

  let confidence =
    typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
      ? obj.confidence
      : 70;
  // Algunos modelos devuelven la confianza como fracción 0..1.
  if (confidence <= 1) confidence *= 100;
  confidence = Math.min(100, Math.max(0, Math.round(confidence)));

  const result: VisionExtraction = { confidence, lines };
  if (typeof obj.invoiceNumber === 'string' && obj.invoiceNumber.trim()) {
    result.invoiceNumber = obj.invoiceNumber.trim();
  }
  if (typeof obj.invoiceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.invoiceDate)) {
    const [, y, m, d] = obj.invoiceDate.match(/^(\d{4})-(\d{2})-(\d{2})$/)!;
    const month = parseInt(m, 10);
    const day = parseInt(d, 10);
    // Febrero puede llegar a 29; el resto según mes (validación simple 1-31).
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      result.invoiceDate = obj.invoiceDate;
    }
    void y;
  }
  return result;
}
