const API_URL = process.env.NEXT_PUBLIC_API_URL;

export interface PurchaseOrderLineDto {
  productId?: string;
  flavorId?: string;
  productName: string;
  flavorName?: string;
  quantity: number;
  unitPurchasePrice: number;
  unitSalePrice?: number;
}

export interface CreatePurchaseOrderDto {
  supplierId: string;
  notes?: string;
  historical?: boolean;
  invoiceNumber?: string;
  invoiceDate?: string;
  lines: PurchaseOrderLineDto[];
}

export interface PurchaseOrderLine {
  id: string;
  orderId: string;
  productId: string | null;
  flavorId: string | null;
  productName: string;
  flavorName: string | null;
  quantity: number;
  remaining: number;
  unitPurchasePrice: number;
  unitSalePrice?: number | null;
  product?: { id: string; name: string; price: number } | null;
  flavor?: { id: string; name: string } | null;
}

export interface PurchaseOrder {
  id: string;
  supplierId: string;
  status: 'PENDING' | 'RECEIVED' | 'CANCELLED';
  notes: string | null;
  totalAmount: number;
  isHistorical?: boolean;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  createdAt: string;
  receivedAt: string | null;
  updatedAt: string;
  supplier: { id: string; name: string };
  lines: PurchaseOrderLine[];
}

export interface PaginatedPurchasesResponse {
  data: PurchaseOrder[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export async function getPurchases(
  page?: number,
  limit?: number,
  status?: string,
  historical?: boolean,
): Promise<PaginatedPurchasesResponse> {
  const url = new URL(`${API_URL}/purchases`);
  if (page) url.searchParams.append('page', page.toString());
  if (limit) url.searchParams.append('limit', limit.toString());
  if (status) url.searchParams.append('status', status);
  if (historical !== undefined) url.searchParams.append('historical', String(historical));

  const response = await fetch(url.toString(), {
    cache: "no-store",
    credentials: "include",
  });

  if (!response.ok) {
    throw new Error("Error al obtener órdenes de compra");
  }

  return response.json();
}

export async function getPurchase(id: string): Promise<PurchaseOrder> {
  const response = await fetch(`${API_URL}/purchases/${id}`, {
    cache: "no-store",
    credentials: "include",
  });

  if (!response.ok) {
    throw new Error("Error al obtener la orden de compra");
  }

  return response.json();
}

export async function createPurchase(data: CreatePurchaseOrderDto): Promise<PurchaseOrder> {
  const response = await fetch(`${API_URL}/purchases`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    throw new Error("Error al crear la orden de compra");
  }

  return response.json();
}

export async function receivePurchase(id: string): Promise<PurchaseOrder> {
  const response = await fetch(`${API_URL}/purchases/${id}/receive`, {
    method: "PATCH",
    credentials: "include",
  });

  if (!response.ok) {
    throw new Error("Error al recibir la orden de compra");
  }

  return response.json();
}

export interface InvoiceExtractionLine {
  code?: string;
  description: string;
  quantity: number;
  unitPurchasePrice: number;
  subtotal: number | null;
}

export interface InvoiceExtractionResult {
  source: "pdf-text" | "ocr" | "vision-ai";
  confidence: number;
  pageCount: number;
  warnings: string[];
  invoiceNumber?: string;
  invoiceDate?: string;
  lines: InvoiceExtractionLine[];
  rawText: string;
}

/**
 * Sube un PDF o foto de factura y devuelve los renglones detectados.
 * No persiste nada: la revisión y confirmación ocurren en la pantalla.
 */
export async function extractInvoice(file: File): Promise<InvoiceExtractionResult> {
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch(`${API_URL}/purchases/extract-invoice`, {
    method: "POST",
    credentials: "include",
    body: formData,
  });

  if (!response.ok) {
    let message = "No se pudo leer la factura";
    try {
      const body = await response.json();
      if (body?.message) message = Array.isArray(body.message) ? body.message[0] : body.message;
    } catch {
      // se mantiene el mensaje genérico
    }
    throw new Error(message);
  }

  return response.json();
}

export async function cancelPurchase(id: string): Promise<PurchaseOrder> {
  const response = await fetch(`${API_URL}/purchases/${id}/cancel`, {
    method: "PATCH",
    credentials: "include",
  });

  if (!response.ok) {
    throw new Error("Error al cancelar la orden de compra");
  }

  return response.json();
}
