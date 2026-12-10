import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { composeInvoiceNotes } from "../lib/invoice-notes.ts";

describe("composeInvoiceNotes", () => {
  it("usa el número y la fecha vigentes (editados por el operador)", () => {
    assert.equal(
      composeInvoiceNotes("0009-00009999", "2026-11-25", "Cargada desde f.pdf"),
      "Factura 0009-00009999 del 25/11/2026 — Cargada desde f.pdf",
    );
  });

  it("si el operador borra el número, no aparece en las notas", () => {
    assert.equal(composeInvoiceNotes("", "", "nota manual"), "nota manual");
  });

  it("sin número ni fecha ni notas devuelve vacío", () => {
    assert.equal(composeInvoiceNotes("  ", "", "   "), "");
  });

  it("conserva la fecha aunque no haya número", () => {
    assert.equal(composeInvoiceNotes("", "2026-01-05", ""), "del 05/01/2026");
  });
});
