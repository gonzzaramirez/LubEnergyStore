"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  createPurchase,
  receivePurchase,
  extractInvoice,
  type PurchaseOrderLineDto,
  type InvoiceExtractionResult,
} from "@/lib/api/purchases";
import { getSuppliers } from "@/lib/api/suppliers";
import { getProducts, createProduct } from "@/lib/api/product";
import { getCategories } from "@/lib/api/category";
import type { Supplier, Product, Category } from "@/lib/types";
import {
  suggestProduct,
  bestProductMatch,
  suggestFlavor,
  findSupplierInText,
  normalizeText,
} from "@/lib/invoice-matching";
import { composeInvoiceNotes } from "@/lib/invoice-notes";
import { toast } from "sonner";
import {
  Loader2,
  Plus,
  Trash2,
  ArrowLeft,
  Search,
  X,
  Upload,
  FileText,
  AlertTriangle,
} from "lucide-react";

interface ReviewLine extends PurchaseOrderLineDto {
  rawDescription: string;
  suggested: boolean;
  // Mejor coincidencia en stock aunque no alcance para sugerir (para explicar
  // en pantalla por qué un renglón quedó sin vincular).
  matchName?: string;
  matchScore?: number;
  flavorSuggested?: boolean;
}

export default function CargarFacturaPage() {
  const router = useRouter();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [supplierId, setSupplierId] = useState("");
  const [notes, setNotes] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [lines, setLines] = useState<ReviewLine[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  // Si la orden ya se creó pero la recepción falló, el reintento reanuda solo
  // la recepción: nunca se crea una segunda orden.
  const [createdPoId, setCreatedPoId] = useState<string | null>(null);
  // Modo histórica: se guarda en el historial sin tocar stock ni precios.
  const [historical, setHistorical] = useState(false);
  // Modal "nuevo producto desde este renglón"
  const [creatingForLine, setCreatingForLine] = useState<number | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);
  const [newProduct, setNewProduct] = useState({
    name: "",
    slug: "",
    sku: "",
    description: "",
    price: 0,
    purchasePrice: 0,
    categoryId: "",
    defaultSupplierId: "",
    flavorsText: "",
  });
  const [loadingData, setLoadingData] = useState(true);
  const [fileName, setFileName] = useState("");
  const [extraction, setExtraction] = useState<InvoiceExtractionResult | null>(null);

  const [productSearch, setProductSearch] = useState<string[]>([]);
  const [openDropdown, setOpenDropdown] = useState<number | null>(null);
  const searchRefs = useRef<(HTMLDivElement | null)[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const [s, p] = await Promise.all([getSuppliers(), getProducts()]);
        setSuppliers(s.filter((x) => x.isActive));
        setProducts(p);
      } catch {
        toast.error("Error al cargar datos");
      } finally {
        setLoadingData(false);
      }
      // Categorías opcionales (solo para el alta rápida); si fallan, el alta sigue sin ellas.
      try {
        setCategories(await getCategories());
      } catch {
        setCategories([]);
      }
    }
    load();
  }, []);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (openDropdown === null) return;
      const el = searchRefs.current[openDropdown];
      if (el && !el.contains(e.target as Node)) {
        setOpenDropdown(null);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [openDropdown]);

  const activeProducts = useMemo(() => products.filter((p) => p.isActive), [products]);
  const getProductById = (id: string) => products.find((p) => p.id === id);

  const buildReviewLines = (result: InvoiceExtractionResult): ReviewLine[] => {
    const built = result.lines.map((line) => {
      const best = bestProductMatch(line.description, activeProducts);
      const suggestion =
        best && best.score >= 0.5 ? best : suggestProduct(line.description, activeProducts);
      // Código de la factura (p. ej. EAN) contra SKU cargado: match exacto manda.
      const byCode = line.code
        ? activeProducts.find(
            (p) => p.sku?.toLowerCase() === line.code!.toLowerCase(),
          )
        : undefined;
      const product = byCode ?? suggestion?.product;
      const flavor = product?.flavors?.length
        ? suggestFlavor(
            line.description,
            product.flavors.filter((f) => f.isActive),
          )
        : null;
      return {
        productId: product?.id,
        flavorId: flavor?.id || undefined,
        flavorName: flavor?.name || undefined,
        productName: product?.name ?? line.description,
        quantity: line.quantity,
        unitPurchasePrice: line.unitPurchasePrice,
        unitSalePrice: product?.price,
        rawDescription: line.description,
        suggested: Boolean(product),
        matchName: byCode ? byCode.name : best?.product.name,
        matchScore: byCode ? 1 : best?.score,
        flavorSuggested: Boolean(flavor),
      };
    });
    // Prioridad: sin vincular > vinculado sin variante > completo.
    const tier = (l: ReviewLine) => {
      if (!l.productId) return 0;
      const p = activeProducts.find((pp) => pp.id === l.productId);
      return p?.flavors?.some((f) => f.isActive) && !l.flavorId ? 1 : 2;
    };
    return built
      .map((l, i) => [l, i] as const)
      .sort((a, b) => tier(a[0]) - tier(b[0]) || a[1] - b[1])
      .map(([l]) => l);
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast.error("El archivo supera los 10 MB");
      return;
    }
    setFileName(file.name);
    setCreatedPoId(null);
    setExtracting(true);
    setExtraction(null);
    try {
      const result = await extractInvoice(file);
      const reviewLines = buildReviewLines(result);
      setLines(reviewLines);
      setProductSearch(reviewLines.map(() => ""));
      setExtraction(result);

      if (result.invoiceNumber) setInvoiceNumber(result.invoiceNumber);
      if (result.invoiceDate) setInvoiceDate(result.invoiceDate);

      const supplierInText = findSupplierInText(result.rawText, suppliers);
      if (supplierInText) {
        setSupplierId(supplierInText.id);
      } else {
        const defaultSuppliers = new Set(
          reviewLines
            .map((l) => (l.productId ? getProductById(l.productId)?.defaultSupplierId : undefined))
            .filter(Boolean),
        );
        if (defaultSuppliers.size === 1) {
          setSupplierId([...defaultSuppliers][0] as string);
        }
      }

      // El número y la fecha se componen en las notas recién al confirmar,
      // usando los valores vigentes de los campos (B1: nunca descartar lo editado).
      setNotes(`Cargada desde ${file.name}`);

      if (reviewLines.length > 0) {
        toast.success(
          `${reviewLines.length} renglón(es) detectado(s): revisá y confirmá`,
        );
      } else {
        toast("No se detectaron renglones: revisá el texto leído y agregalos a mano");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo leer la factura");
    } finally {
      setExtracting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const updateLine = (idx: number, updates: Partial<ReviewLine>) => {
    setLines(lines.map((line, i) => (i === idx ? { ...line, ...updates } : line)));
  };

  const selectProduct = (idx: number, productId: string) => {
    const product = getProductById(productId);
    if (!product) return;
    setLines(
      lines.map((line, i) =>
        i === idx
          ? {
              ...line,
              productId: product.id,
              productName: product.name,
              flavorId: undefined,
              flavorName: undefined,
              flavorSuggested: false,
              unitSalePrice: line.unitSalePrice ?? product.price,
            }
          : line,
      ),
    );
    setProductSearch(productSearch.map((s, i) => (i === idx ? "" : s)));
    setOpenDropdown(null);
  };

  const clearProduct = (idx: number) => {
    const current = lines[idx];
    if (!current) return;
    const best = bestProductMatch(current.rawDescription, activeProducts);
    // Al desvincular, el renglón vuelve al frente: necesita decisión.
    setLines((prev) => {
      const next = [...prev];
      const [removed] = next.splice(idx, 1);
      if (!removed) return prev;
      return [
        {
          ...removed,
          productId: undefined,
          flavorId: undefined,
          flavorName: undefined,
          productName: removed.rawDescription,
          suggested: false,
          unitSalePrice: undefined,
          matchName: best?.product.name,
          matchScore: best?.score,
        },
        ...next,
      ];
    });
    setProductSearch((prev) => {
      const next = [...prev];
      next.splice(idx, 1);
      return ["", ...next];
    });
    setOpenDropdown(0);
  };

  const addLine = () => {
    setLines([
      ...lines,
      { productName: "", quantity: 1, unitPurchasePrice: 0, rawDescription: "", suggested: false },
    ]);
    setProductSearch([...productSearch, ""]);
  };

  const removeLine = (idx: number) => {
    setLines(lines.filter((_, i) => i !== idx));
    setProductSearch(productSearch.filter((_, i) => i !== idx));
    if (openDropdown === idx) setOpenDropdown(null);
  };

  const totalAmount = lines.reduce((s, l) => s + l.quantity * l.unitPurchasePrice, 0);
  const unlinkedCount = lines.filter((l) => !l.productId).length;
  const missingVariantCount = lines.filter((l) => {
    const p = l.productId ? getProductById(l.productId) : undefined;
    return Boolean(p?.flavors?.some((f) => f.isActive)) && !l.flavorId;
  }).length;

  const generateSlug = (name: string) =>
    normalizeText(name).replace(/ /g, "-").replace(/^-+|-+$/g, "").slice(0, 80);

  const openCreateProduct = (idx: number) => {
    const line = lines[idx];
    if (!line) return;
    const baseName = line.rawDescription || line.productName;
    const slug = generateSlug(baseName);
    setNewProduct({
      name: baseName,
      slug,
      sku: slug.toUpperCase().replace(/-/g, "").slice(0, 20),
      description: invoiceNumber
        ? `Creado desde la factura ${invoiceNumber}`
        : "Creado desde una factura de compra",
      price: line.unitSalePrice ?? 0,
      purchasePrice: line.unitPurchasePrice || 0,
      categoryId: "",
      defaultSupplierId: supplierId || "",
      flavorsText: "",
    });
    setCreatingForLine(idx);
  };

  const submitCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingForLine === null) return;
    if (!newProduct.name.trim() || !newProduct.slug.trim() || !newProduct.sku.trim()) {
      toast.error("Completá nombre, slug y SKU");
      return;
    }
    if (!(newProduct.price > 0)) {
      toast.error("Cargá un precio de venta mayor a 0");
      return;
    }
    setSavingProduct(true);
    try {
      const flavorNames = newProduct.flavorsText
        .split("\n")
        .map((n) => n.trim())
        .filter(Boolean);
      const created = await createProduct({
        name: newProduct.name.trim(),
        slug: newProduct.slug.trim(),
        sku: newProduct.sku.trim(),
        description: newProduct.description.trim() || newProduct.name.trim(),
        price: Number(newProduct.price),
        purchasePrice: newProduct.purchasePrice > 0 ? Number(newProduct.purchasePrice) : undefined,
        categoryId: newProduct.categoryId ? Number(newProduct.categoryId) : undefined,
        defaultSupplierId: newProduct.defaultSupplierId || undefined,
        stockQuantity: 0,
        flavors: flavorNames.length
          ? flavorNames.map((name) => ({ name, stockQuantity: 0 }))
          : undefined,
      });
      setProducts((prev) => [created, ...prev]);
      const idx = creatingForLine;
      const createdFlavor =
        created.flavors?.length
          ? suggestFlavor(
              lines[idx]?.rawDescription || "",
              created.flavors.filter((f) => f.isActive !== false),
            )
          : null;
      setLines((prev) =>
        prev.map((line, i) =>
          i === idx
            ? {
                ...line,
                productId: created.id,
                productName: created.name,
                flavorId: createdFlavor?.id,
                flavorName: createdFlavor?.name,
                flavorSuggested: Boolean(createdFlavor),
                unitSalePrice: line.unitSalePrice ?? created.price,
                suggested: false,
                matchName: undefined,
                matchScore: undefined,
              }
            : line,
        ),
      );
      setCreatingForLine(null);
      toast.success(`Producto «${created.name}» creado y vinculado`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "No se pudo crear el producto",
      );
    } finally {
      setSavingProduct(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supplierId) {
      toast.error("Seleccioná un proveedor");
      return;
    }
    if (lines.length === 0) {
      toast.error("Agregá al menos un renglón");
      return;
    }
    if (!historical && lines.some((l) => !l.productId)) {
      toast.error("Vinculá cada renglón a un producto del stock (buscalo y elegilo)");
      return;
    }
    if (lines.some((l) => l.quantity < 1)) {
      toast.error("La cantidad de cada renglón debe ser al menos 1");
      return;
    }
    if (!historical && lines.some((l) => !(l.unitPurchasePrice > 0))) {
      toast.error("Cargá el precio de compra en cada renglón (no puede quedar en 0: se guardaría como costo)");
      return;
    }
    const missingFlavor = lines.some((l) => {
      const product = l.productId ? getProductById(l.productId) : undefined;
      return product?.flavors?.some((f) => f.isActive) && !l.flavorId;
    });
    if (!historical && missingFlavor) {
      toast.error("Elegí la variante en los renglones que la tienen");
      return;
    }

    setSaving(true);
    let poId = createdPoId;
    try {
      const payloadLines: PurchaseOrderLineDto[] = lines.map((l) => ({
        productId: l.productId,
        flavorId: l.flavorId,
        productName: l.productName,
        flavorName: l.flavorName,
        quantity: Number(l.quantity),
        unitPurchasePrice: Number(l.unitPurchasePrice),
        unitSalePrice: l.unitSalePrice,
      }));
      if (!poId) {
        const po = await createPurchase({
          supplierId,
          notes: composeInvoiceNotes(invoiceNumber, invoiceDate, notes) || undefined,
          historical: historical || undefined,
          invoiceNumber: invoiceNumber.trim() || undefined,
          invoiceDate: invoiceDate || undefined,
          lines: payloadLines,
        });
        poId = po.id;
        setCreatedPoId(po.id);
      }
      if (!historical) {
        await receivePurchase(poId);
      }
      toast.success(
        historical
          ? "Factura antigua guardada en el historial (no se sumó al stock)"
          : "Compra registrada: stock y costo actualizados",
      );
      router.push(`/dashboard/compras/${poId}`);
    } catch {
      toast.error(
        historical && poId
          ? "La factura ya quedó guardada en el historial: revisá el detalle en Órdenes de Compra."
          : poId
            ? "La orden ya se creó y quedó pendiente: tocá de nuevo para reintentar solo la recepción (no se duplica la compra)."
            : "No se pudo completar la confirmación. Revisá en Órdenes de Compra si quedó una orden pendiente y recibila desde el detalle.",
      );
    } finally {
      setSaving(false);
    }
  };

  if (loadingData) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
      </div>
    );
  }

  const inputClass =
    "w-full px-3 py-2 border border-slate-200 rounded-md bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-black text-sm transition-colors";

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <Link
          href="/dashboard/compras"
          className="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-md transition-colors"
        >
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Cargar factura de compra</h1>
          <p className="text-muted-foreground text-sm">
            Subí el PDF o una foto: el sistema lee los renglones y vos revisás, editás y confirmás
          </p>
        </div>
      </div>

      {/* Upload */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-5 space-y-3">
        <h2 className="font-semibold flex items-center gap-2.5">
          <span className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-slate-100">
            <FileText className="w-4 h-4 text-slate-600" />
          </span>
          Factura (PDF o foto)
        </h2>
        <input
          ref={fileInputRef}
          id="invoice-file"
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => handleFile(e.target.files?.[0])}
        />
        <label
          htmlFor="invoice-file"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFile(e.dataTransfer.files?.[0]);
          }}
          className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-slate-300 rounded-lg py-8 px-4 text-center cursor-pointer hover:border-slate-400 hover:bg-slate-50 transition-colors"
        >
          {extracting ? (
            <>
              <Loader2 className="w-8 h-8 animate-spin text-slate-400" />
              <p className="text-sm text-slate-600">
                Leyendo la factura{fileName ? `: ${fileName}` : ""}…
              </p>
              <p className="text-xs text-slate-400">
                Si es una foto puede tardar unos segundos
              </p>
            </>
          ) : (
            <>
              <Upload className="w-8 h-8 text-slate-400" />
              <p className="text-sm text-slate-600">
                Arrastrá el archivo acá o hacé clic para elegirlo
              </p>
              <p className="text-xs text-slate-400">PDF, JPG, PNG o WEBP — máximo 10 MB</p>
              {fileName && <p className="text-xs font-medium text-slate-600">{fileName}</p>}
            </>
          )}
        </label>

      </div>

      <form
        onSubmit={handleSubmit}
        className="grid gap-6 lg:grid-cols-[360px_minmax(0,1fr)] items-start"
      >
        {/* Columna lateral: comprobante + resumen + confirmación */}
        <aside className="order-2 lg:order-1 lg:sticky lg:top-6 space-y-4">
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-5 space-y-4">
          <h2 className="font-semibold">Proveedor y comprobante</h2>
          <div>
            <span className="block text-sm font-medium text-slate-700 mb-1">Tipo de carga</span>
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                aria-pressed={!historical}
                onClick={() => setHistorical(false)}
                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  !historical
                    ? "bg-black text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Compra para stock
              </button>
              <button
                type="button"
                aria-pressed={historical}
                onClick={() => setHistorical(true)}
                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  historical
                    ? "bg-black text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Factura antigua
              </button>
            </div>
            <p className="text-xs text-slate-400 mt-1.5">
              {historical
                ? "Histórica: se guarda en el historial con su fecha y número. No suma stock ni cambia precios actuales, y puede quedar sin vincular."
                : "Suma stock y actualiza el precio de compra al confirmar."}
            </p>
          </div>
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={inputClass} required>
            <option value="">Seleccioná un proveedor</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">N° de factura</label>
              <input
                type="text"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                className={inputClass}
                placeholder="0001-00001234"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Fecha</label>
              <input
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Notas</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={inputClass}
              rows={2}
              placeholder="Notas opcionales..."
            />
          </div>
        </div>

        {extraction && (
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-5 space-y-3">
            <h3 className="font-semibold text-sm">Lectura de la factura</h3>
            <p className="text-xs text-slate-500">
              {extraction.source === "vision-ai"
                ? "Visión AI (testeo)"
                : extraction.source === "ocr"
                  ? "OCR sobre la imagen"
                  : "Texto del PDF"}{" "}
              · {extraction.pageCount} página(s)
              {fileName ? ` · ${fileName}` : ""}
            </p>
            <div>
              <div className="flex justify-between text-xs text-slate-500 mb-1">
                <span>Confianza orientativa</span>
                <span className="font-semibold text-slate-700">
                  {extraction.confidence}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    extraction.confidence >= 80
                      ? "bg-green-500"
                      : extraction.confidence >= 50
                        ? "bg-amber-400"
                        : "bg-red-400"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, extraction.confidence))}%` }}
                />
              </div>
            </div>
            {extraction.warnings.length > 0 && (
              <div className="flex gap-2 bg-amber-50 border border-amber-200 rounded-md p-3 text-sm text-amber-800">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <ul className="list-disc ml-4 space-y-1">
                  {extraction.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-5 space-y-4">
          <h3 className="font-semibold text-sm">Estado de la carga</h3>
          <ul className="space-y-2 text-sm">
            <li className="flex items-center justify-between">
              <span className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-green-500" /> Completos
              </span>
              <strong>
                {lines.length - unlinkedCount - missingVariantCount}
              </strong>
            </li>
            <li className="flex items-center justify-between">
              <span className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-red-500" /> Sin vincular
              </span>
              <strong className={!historical && unlinkedCount > 0 ? "text-red-600" : ""}>
                {unlinkedCount}
              </strong>
            </li>
            <li className="flex items-center justify-between">
              <span className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400" /> Sin variante
              </span>
              <strong className={!historical && missingVariantCount > 0 ? "text-amber-600" : ""}>
                {missingVariantCount}
              </strong>
            </li>
          </ul>
          <div className="flex items-end justify-between border-t border-slate-200 pt-3">
            <span className="text-sm text-slate-500">Total de la compra</span>
            <span className="text-xl font-bold tabular-nums">
              ${totalAmount.toLocaleString("es-AR")}
            </span>
          </div>
          <button
            type="submit"
            disabled={saving || extracting}
            className="w-full px-4 py-3 bg-black text-white rounded-lg hover:bg-slate-800 transition-colors text-sm font-medium disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {historical
              ? "Guardar en el historial (sin tocar stock)"
              : createdPoId
                ? "Reintentar recepción de la compra"
                : "Confirmar compra y sumar al stock"}
          </button>
          <p className="text-xs text-slate-400">
            {historical
              ? "Queda registrada con su fecha y número. No suma stock ni cambia precios actuales."
              : "Nada se guarda hasta que confirmás. Revisá cada renglón contra la factura."}
          </p>
        </div>

        {extraction?.rawText && (
          <details className="bg-white border border-slate-200 rounded-xl shadow-sm p-5">
            <summary className="text-sm font-medium cursor-pointer">Texto leído de la factura</summary>
            <pre className="mt-3 text-xs text-slate-600 whitespace-pre-wrap max-h-64 overflow-y-auto">
              {extraction.rawText}
            </pre>
          </details>
        )}
        </aside>

        {/* Lines */}
        <section className="order-1 lg:order-2 bg-white border border-slate-200 rounded-xl shadow-sm p-5 space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Renglones</h2>
              <p className="text-xs text-slate-400">
                {lines.length} renglón(es) — revisá y editá todo antes de confirmar
              </p>
            </div>
            <button
              type="button"
              onClick={addLine}
              className="flex items-center gap-1 text-sm border border-slate-300 rounded-md px-3 py-1.5 hover:bg-slate-50 shrink-0"
            >
              <Plus className="w-4 h-4" />
              Agregar renglón
            </button>
          </div>

          {lines.length === 0 && (
            <div className="border-2 border-dashed border-slate-200 rounded-xl py-12 px-4 text-center space-y-2">
              <FileText className="w-8 h-8 mx-auto text-slate-300" />
              <p className="text-sm text-slate-500 font-medium">
                Todavía no hay renglones
              </p>
              <p className="text-xs text-slate-400">
                Subí una factura para pre-cargarlos acá, o agregalos a mano con el
                botón de arriba.
              </p>
            </div>
          )}

          {!historical && (unlinkedCount > 0 || missingVariantCount > 0) && (
            <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-md p-3 text-sm text-red-700">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {unlinkedCount > 0 && (
                  <>
                    <strong>{unlinkedCount} renglón(es) sin vincular</strong> — buscá el
                    producto en el stock o creá uno nuevo desde el mismo renglón.{" "}
                  </>
                )}
                {missingVariantCount > 0 && (
                  <>
                    <strong>{missingVariantCount} renglón(es) sin variante</strong> —
                    elegí la variante del producto para poder confirmar.
                  </>
                )}
              </span>
            </div>
          )}

          {lines.map((line, idx) => {
            const selectedProduct = line.productId ? getProductById(line.productId) : undefined;
            const hasFlavors = Boolean(selectedProduct?.flavors?.some((f) => f.isActive));
            const needsVariant = hasFlavors && !line.flavorId;
            const incomplete = !historical && (!line.productId || needsVariant);
            const searchTerm = (productSearch[idx] || "").toLowerCase();
            const filteredProducts = activeProducts.filter(
              (p) =>
                p.name.toLowerCase().includes(searchTerm) ||
                (p.category?.name || "").toLowerCase().includes(searchTerm),
            );
            const isOpen = openDropdown === idx;

            return (
              <div
                key={idx}
                className={`flex flex-col gap-3 rounded-xl border p-4 shadow-sm ${
                  incomplete
                    ? "border-red-300 bg-red-50/60"
                    : "border-slate-200 bg-white"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[11px] font-bold tabular-nums">
                    #{idx + 1}
                  </span>
                  {!line.productId ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-[11px] font-semibold">
                      Sin vincular
                    </span>
                  ) : needsVariant ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[11px] font-semibold">
                      Sin variante
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-green-100 text-green-700 text-[11px] font-semibold">
                      Completo
                    </span>
                  )}
                  {line.productId &&
                    line.suggested &&
                    typeof line.matchScore === "number" && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-green-50 border border-green-200 text-green-700 text-[11px] font-medium">
                        Sugerido {Math.round(line.matchScore * 100)}%
                      </span>
                    )}
                </div>
                <div className="flex flex-wrap gap-3 items-start">
                  <div className="flex-[1.5] min-w-[220px] space-y-1 relative" ref={(el) => { searchRefs.current[idx] = el; }}>
                    <label className="text-xs text-slate-500 font-medium">Producto *</label>
                    {line.productId && selectedProduct ? (
                      <div className="flex items-center gap-2 px-3 py-2 border border-slate-300 bg-slate-50 rounded-md text-sm">
                        <span className="flex-1 font-medium truncate">{selectedProduct.name}</span>
                        <span className="text-slate-400 text-xs">
                          ${selectedProduct.price.toLocaleString("es-AR")}
                        </span>
                        <button type="button" onClick={() => clearProduct(idx)} className="p-0.5 text-slate-400 hover:text-red-500 rounded transition-colors">
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none">
                          <Search className="h-3.5 w-3.5 text-slate-400" />
                        </div>
                        <input
                          type="text"
                          placeholder="Buscá un producto..."
                          value={productSearch[idx] || ""}
                          onChange={(e) => {
                            const newSearch = [...productSearch];
                            newSearch[idx] = e.target.value;
                            setProductSearch(newSearch);
                          }}
                          onFocus={() => setOpenDropdown(idx)}
                          className="pl-8 w-full px-3 py-2 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-black text-sm"
                        />
                      </div>
                    )}

                    {isOpen && !line.productId && (
                      <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-md shadow-lg max-h-60 overflow-y-auto">
                        {searchTerm.length < 2 ? (
                          <p className="text-xs text-slate-400 p-3 text-center">
                            Escribí al menos 2 caracteres para buscar
                          </p>
                        ) : filteredProducts.length === 0 ? (
                          <p className="text-sm text-slate-400 p-3 text-center">
                            Sin resultados para &quot;{searchTerm}&quot;
                          </p>
                        ) : (
                          filteredProducts.slice(0, 12).map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => selectProduct(idx, p.id)}
                              className="w-full text-left px-3 py-2.5 text-sm hover:bg-slate-50 flex items-center gap-2 transition-colors border-b border-slate-50 last:border-0"
                            >
                              <span className="flex-1 truncate font-medium">{p.name}</span>
                              {p.category?.name && (
                                <span className="text-[10px] uppercase tracking-wider text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded shrink-0">
                                  {p.category.name}
                                </span>
                              )}
                              {p.flavors?.length ? (
                                <span className="text-[10px] uppercase tracking-wider text-purple-700 bg-purple-100 px-1.5 py-0.5 rounded shrink-0">
                                  {p.flavors.length} variantes
                                </span>
                              ) : null}
                              <span className="text-slate-500 text-xs font-semibold shrink-0 tabular-nums">
                                ${p.price.toLocaleString("es-AR")}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>

                  {hasFlavors && (
                    <div className="w-44 space-y-1">
                      <label
                        className={`text-xs font-medium ${
                          needsVariant ? "text-red-600" : "text-slate-500"
                        }`}
                      >
                        {needsVariant ? "Variante * — falta elegir" : "Variante *"}
                      </label>
                      <select
                        value={line.flavorId || ""}
                        onChange={(e) => {
                          const flavor = selectedProduct!.flavors!.find((f) => f.id === e.target.value);
                          updateLine(idx, { flavorId: e.target.value || undefined, flavorName: flavor?.name || undefined, flavorSuggested: false });
                        }}
                        className={`${inputClass} ${
                          needsVariant ? "border-red-400 bg-red-50" : ""
                        }`}
                        required
                      >
                        <option value="">Elegí variante...</option>
                        {selectedProduct!.flavors!.filter((f) => f.isActive).map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name} {f.price ? `($${f.price.toLocaleString("es-AR")})` : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="w-20 space-y-1">
                    <label className="text-xs text-slate-500 font-medium">Cant.</label>
                    <input
                      type="number"
                      min={1}
                      value={line.quantity}
                      onChange={(e) => updateLine(idx, { quantity: parseInt(e.target.value) || 1 })}
                      className={inputClass}
                    />
                  </div>

                  <div className="w-28 space-y-1">
                    <label className="text-xs text-slate-500 font-medium">P. compra</label>
                    <input
                      type="number"
                      min={0}
                      value={line.unitPurchasePrice}
                      onChange={(e) => updateLine(idx, { unitPurchasePrice: parseInt(e.target.value) || 0 })}
                      className={inputClass}
                      required
                    />
                  </div>

                  <div className="w-28 space-y-1">
                    <label className="text-xs text-slate-500 font-medium">P. venta</label>
                    <input
                      type="number"
                      min={0}
                      value={line.unitSalePrice ?? ""}
                      onChange={(e) =>
                        updateLine(idx, { unitSalePrice: e.target.value ? parseInt(e.target.value) : undefined })
                      }
                      className={inputClass}
                      placeholder="Opcional"
                    />
                  </div>

                  <button type="button" onClick={() => removeLine(idx)} className="mt-6 p-1.5 text-red-500 hover:text-red-700 hover:bg-red-50 rounded transition-colors">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex flex-col gap-1.5 text-xs ml-1">
                  {line.productId && line.suggested && (
                    <span className="text-green-600 font-medium">
                      Sugerido por nombre
                      {typeof line.matchScore === "number"
                        ? ` (${Math.round(line.matchScore * 100)}%)`
                        : ""}{" "}
                      — confirmá que sea este
                    </span>
                  )}
                  {needsVariant && (
                    <span className="text-red-600 font-medium">
                      Falta elegir la variante de «{selectedProduct?.name}»
                    </span>
                  )}
                  {line.productId &&
                    line.flavorSuggested &&
                    line.flavorName && (
                      <span className="text-green-600">
                        Variante sugerida por la descripción: {line.flavorName}
                      </span>
                    )}
                  {!line.productId && (
                    <div className="flex flex-col gap-1.5 text-red-700">
                      <span>
                        <strong>La factura dice:</strong> «
                        {line.rawDescription || line.productName || "—"}»
                      </span>
                      {line.matchName ? (
                        <span>
                          Coincidencia más cercana: «{line.matchName}» (
                          {Math.round((line.matchScore ?? 0) * 100)}%) — no alcanza:
                          elegí otro producto o creá uno nuevo.
                        </span>
                      ) : (
                        <span>Sin coincidencias en el stock cargado.</span>
                      )}
                      <button
                        type="button"
                        onClick={() => openCreateProduct(idx)}
                        className="self-start flex items-center gap-1 px-2.5 py-1.5 bg-red-600 text-white rounded-md hover:bg-red-700 font-medium"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Crear producto nuevo con este nombre
                      </button>
                    </div>
                  )}
                  {line.productId &&
                    line.rawDescription &&
                    line.rawDescription !== line.productName && (
                      <span className="text-slate-400">
                        La factura dice: «{line.rawDescription}»
                      </span>
                    )}
                </div>
              </div>
            );
          })}

        </section>
      </form>

      {/* Alta rápida de producto desde un renglón sin vincular */}
      {creatingForLine !== null && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={submitCreateProduct}
            className="bg-white rounded-lg shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 space-y-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-lg font-semibold">Nuevo producto desde la factura</h3>
                <p className="text-sm text-slate-500">
                  La factura dice: «
                  {lines[creatingForLine]?.rawDescription ||
                    lines[creatingForLine]?.productName}
                  »
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreatingForLine(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-700">Nombre *</label>
              <input
                type="text"
                value={newProduct.name}
                onChange={(e) =>
                  setNewProduct((prev) => ({
                    ...prev,
                    name: e.target.value,
                    slug: generateSlug(e.target.value),
                    sku: generateSlug(e.target.value).toUpperCase().replace(/-/g, "").slice(0, 20),
                  }))
                }
                className={inputClass}
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-sm font-medium text-slate-700">Slug *</label>
                <input
                  type="text"
                  value={newProduct.slug}
                  onChange={(e) => setNewProduct({ ...newProduct, slug: e.target.value })}
                  className={inputClass}
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="block text-sm font-medium text-slate-700">SKU *</label>
                <input
                  type="text"
                  value={newProduct.sku}
                  onChange={(e) => setNewProduct({ ...newProduct, sku: e.target.value })}
                  className={inputClass}
                  required
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-700">Descripción *</label>
              <textarea
                value={newProduct.description}
                onChange={(e) => setNewProduct({ ...newProduct, description: e.target.value })}
                className={inputClass}
                rows={2}
                required
              />
            </div>

            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-700">
                Variantes (una por línea, opcional)
              </label>
              <textarea
                value={newProduct.flavorsText}
                onChange={(e) =>
                  setNewProduct({ ...newProduct, flavorsText: e.target.value })
                }
                className={inputClass}
                rows={3}
                placeholder={"Vainilla\nChocolate\nSin sabor"}
              />
              <p className="text-xs text-slate-400">
                Si la descripción de la factura menciona una, queda elegida al crear.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-sm font-medium text-slate-700">Categoría</label>
                <select
                  value={newProduct.categoryId}
                  onChange={(e) => setNewProduct({ ...newProduct, categoryId: e.target.value })}
                  className={inputClass}
                >
                  <option value="">Sin categoría</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="block text-sm font-medium text-slate-700">Proveedor habitual</label>
                <select
                  value={newProduct.defaultSupplierId}
                  onChange={(e) =>
                    setNewProduct({ ...newProduct, defaultSupplierId: e.target.value })
                  }
                  className={inputClass}
                >
                  <option value="">Sin proveedor</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-sm font-medium text-slate-700">Precio de venta *</label>
                <input
                  type="number"
                  min={1}
                  value={newProduct.price || ""}
                  onChange={(e) =>
                    setNewProduct({ ...newProduct, price: parseInt(e.target.value) || 0 })
                  }
                  className={inputClass}
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="block text-sm font-medium text-slate-700">Precio de compra</label>
                <input
                  type="number"
                  min={0}
                  value={newProduct.purchasePrice || ""}
                  onChange={(e) =>
                    setNewProduct({
                      ...newProduct,
                      purchasePrice: parseInt(e.target.value) || 0,
                    })
                  }
                  className={inputClass}
                />
              </div>
            </div>

            <p className="text-xs text-slate-400">
              El stock arranca en 0: se suma la cantidad de este renglón al confirmar la compra.
            </p>

            <div className="flex gap-2 justify-end pt-2">
              <button
                type="button"
                onClick={() => setCreatingForLine(null)}
                className="px-4 py-2 border border-slate-300 rounded-md text-sm hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingProduct}
                className="px-4 py-2 bg-black text-white rounded-md text-sm hover:bg-slate-800 disabled:opacity-50 flex items-center gap-2"
              >
                {savingProduct && <Loader2 className="w-4 h-4 animate-spin" />}
                Crear y vincular
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
