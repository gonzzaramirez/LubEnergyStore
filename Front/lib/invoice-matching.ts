/**
 * Matching liviano de renglones de factura contra el stock cargado.
 * Solo sugiere: la confirmación final siempre es del operador en pantalla.
 */

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function tokenSet(value: string): Set<string> {
  const normalized = normalizeText(value);
  return new Set(normalized ? normalized.split(" ") : []);
}

/**
 * Similitud entre la descripción de la factura y un nombre cargado (0..1).
 * Base: coeficiente Dice sobre tokens. Bonus si el nombre normalizado
 * está contenido como substring en la descripción normalizada.
 */
export function scoreNameMatch(description: string, candidateName: string): number {
  const descTokens = tokenSet(description);
  const nameTokens = tokenSet(candidateName);
  if (descTokens.size === 0 || nameTokens.size === 0) return 0;

  let intersection = 0;
  for (const token of nameTokens) {
    if (descTokens.has(token)) intersection++;
  }

  let score = (2 * intersection) / (descTokens.size + nameTokens.size);

  const normalizedDesc = normalizeText(description);
  const normalizedName = normalizeText(candidateName);
  if (normalizedName && normalizedDesc.includes(normalizedName)) {
    score = Math.max(score, 0.85);
  }

  return Math.min(1, Math.max(0, score));
}

export interface ProductLike {
  id: string;
  name: string;
}

/**
 * Mejor coincidencia disponible aunque no alcance el umbral de sugerencia.
 * Sirve para explicarle al operador qué es lo más parecido que hay en stock.
 * Devuelve null solo cuando no hay productos cargados.
 */
export function bestProductMatch<T extends ProductLike>(
  description: string,
  products: T[],
): { product: T; score: number } | null {
  let best: { product: T; score: number } | null = null;
  for (const product of products) {
    const score = scoreNameMatch(description, product.name);
    if (!best || score > best.score) {
      best = { product, score };
    }
  }
  return best;
}

export function suggestProduct<T extends ProductLike>(
  description: string,
  products: T[],
  threshold = 0.5,
): { product: T; score: number } | null {
  const best = bestProductMatch(description, products);
  return best && best.score >= threshold ? best : null;
}

/**
 * Detecta la variante cuando todos sus tokens aparecen en la descripción.
 */
export function suggestFlavor<T extends { id: string; name: string }>(
  description: string,
  flavors: T[],
): T | null {
  const descTokens = tokenSet(description);
  let best: T | null = null;
  let bestTokenCount = 0;

  for (const flavor of flavors) {
    const flavorTokens = [...tokenSet(flavor.name)];
    if (flavorTokens.length === 0) continue;
    if (flavorTokens.every((t) => descTokens.has(t)) && flavorTokens.length > bestTokenCount) {
      best = flavor;
      bestTokenCount = flavorTokens.length;
    }
  }

  return best;
}

/**
 * Busca un proveedor cargado cuyo nombre aparece en el texto extraído
 * (p. ej. la razón social del encabezado de la factura).
 */
export function findSupplierInText<T extends { id: string; name: string }>(
  text: string,
  suppliers: T[],
): T | null {
  const normalizedText = ` ${normalizeText(text)} `;
  let best: T | null = null;
  let bestLength = 0;

  for (const supplier of suppliers) {
    const normalizedName = normalizeText(supplier.name);
    if (normalizedName.length >= 3 && normalizedText.includes(normalizedName)) {
      if (normalizedName.length > bestLength) {
        best = supplier;
        bestLength = normalizedName.length;
      }
    }
  }

  return best;
}
