"use client";

import { Suspense, useState, useEffect, useCallback } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { getSales, Sale } from "@/lib/api/sales";
import { getDiscountCodes } from "@/lib/api/discount-code";
import { DiscountCode } from "@/lib/types";
import SalesTable from "./components/sales-table";
import CreateSaleDialog from "./components/create-sale-dialog";
import { Plus } from "lucide-react";

export default function VentasPageWrapper() {
  return (
    <Suspense fallback={<div className="p-4 text-slate-500">Cargando...</div>}>
      <VentasPage />
    </Suspense>
  );
}

function VentasPage() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const currentPage = parseInt(searchParams.get("page") || "1", 10);
  const [totalPages, setTotalPages] = useState(1);

  const [sales, setSales] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  // Date filters from URL
  const [startDate, setStartDate] = useState(searchParams.get("startDate") || "");
  const [endDate, setEndDate] = useState(searchParams.get("endDate") || "");

  const [isDialogOpen, setIsDialogOpen] = useState(false);

  const [discountCodes, setDiscountCodes] = useState<DiscountCode[]>([]);
  const [discountCodeFilter, setDiscountCodeFilter] = useState("");

  const updateURL = useCallback(
    (params: Record<string, string | undefined>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, val] of Object.entries(params)) {
        if (val) next.set(key, val);
        else next.delete(key);
      }
      const qs = next.toString();
      router.replace(`/dashboard/ventas${qs ? `?${qs}` : ""}`, { scroll: false });
    },
    [router, searchParams],
  );

  const goToPage = (page: number) => {
    updateURL({ page: page > 1 ? String(page) : undefined });
  };

  const fetchSales = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await getSales(
        currentPage,
        20,
        startDate || undefined,
        endDate || undefined,
        discountCodeFilter || undefined,
      );
      setSales(response.data);
      setTotalPages(response.totalPages);
    } catch (err: any) {
      setError(err.message || "Error al cargar las ventas");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSales();
  }, [currentPage, startDate, endDate, discountCodeFilter]);

  useEffect(() => {
    getDiscountCodes()
      .then((data) => setDiscountCodes(data))
      .catch(() => {});
  }, []);

  const handleSaleCreated = () => {
    goToPage(1);
    fetchSales();
    setIsDialogOpen(false);
  };

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Ventas
          </h1>
          <p className="text-slate-500">
            Registro de ventas presenciales/manuales
          </p>
        </div>
        <button
          onClick={() => setIsDialogOpen(true)}
          className="flex items-center gap-2 px-4 py-2 bg-black text-white rounded-md hover:bg-slate-800 transition-colors"
        >
          <Plus className="w-4 h-4" />
          Registrar Venta
        </button>
      </div>

      <div className="flex flex-col md:flex-row gap-4 items-end bg-white p-4 rounded-lg border border-slate-200">
        <div className="flex flex-col gap-1 w-full md:w-auto">
          <label className="text-sm font-medium text-slate-700">Desde</label>
          <input
            type="date"
            value={startDate}
            onChange={(e) => {
              setStartDate(e.target.value);
              updateURL({ startDate: e.target.value || undefined, page: undefined });
            }}
            className="px-3 py-2 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-black"
          />
        </div>
        <div className="flex flex-col gap-1 w-full md:w-auto">
          <label className="text-sm font-medium text-slate-700">Hasta</label>
          <input
            type="date"
            value={endDate}
            onChange={(e) => {
              setEndDate(e.target.value);
              updateURL({ endDate: e.target.value || undefined, page: undefined });
            }}
            className="px-3 py-2 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-black"
          />
        </div>
        <div className="flex flex-col gap-1 w-full md:w-auto">
          <label className="text-sm font-medium text-slate-700">Cupón</label>
          <select
            value={discountCodeFilter}
            onChange={(e) => {
              setDiscountCodeFilter(e.target.value);
              updateURL({ page: undefined });
            }}
            className="px-3 py-2 border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-black text-sm"
          >
            <option value="">Todos</option>
            <option value="__none__">Sin cupón</option>
            {discountCodes.map((c) => (
              <option key={c.id} value={c.code}>
                {c.code}
              </option>
            ))}
          </select>
        </div>
        <div className="w-full md:w-auto flex items-center justify-between gap-2">
          <button
            onClick={() => {
              setStartDate("");
              setEndDate("");
              setDiscountCodeFilter("");
              updateURL({ startDate: undefined, endDate: undefined, page: undefined });
            }}
            className="text-sm text-slate-500 hover:text-black underline"
          >
            Limpiar filtros
          </button>
        </div>
      </div>

      {error ? (
        <div className="p-4 bg-red-50 text-red-600 rounded-lg">{error}</div>
      ) : loading ? (
        <div className="py-12 flex justify-center text-slate-500">Cargando ventas...</div>
      ) : (
        <SalesTable sales={sales} page={currentPage} totalPages={totalPages} onPageChange={goToPage} />
      )}

      {isDialogOpen && (
        <CreateSaleDialog
          onClose={() => setIsDialogOpen(false)}
          onSuccess={handleSaleCreated}
        />
      )}
    </div>
  );
}
