import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeText,
  scoreNameMatch,
  suggestProduct,
  suggestFlavor,
  findSupplierInText,
} from "../lib/invoice-matching.ts";

const products = [
  { id: "p1", name: "Aceite Shell Helix 10W40 4L" },
  { id: "p2", name: "Castrol GTX 20W50 4L" },
  { id: "p3", name: "Filtro Mann W868/30" },
];

describe("normalizeText", () => {
  it("pasa a minúsculas, saca acentos y separadores", () => {
    assert.equal(normalizeText("Aceite Shell Hélix 10W-40"), "aceite shell helix 10w 40");
  });
});

describe("scoreNameMatch", () => {
  it("puntúa alto cuando el nombre cargado está contenido en la descripción", () => {
    const score = scoreNameMatch("ACEITE SHELL HELIX 10W40 4L", "Aceite Shell Helix 10W40 4L");
    assert.ok(score >= 0.8, `score=${score}`);
  });

  it("puntúa bajo para productos sin relación", () => {
    const score = scoreNameMatch("FILTRO MANN W868/30", "Castrol GTX 20W50 4L");
    assert.ok(score < 0.3, `score=${score}`);
  });
});

describe("suggestProduct", () => {
  it("elige el producto cargado que mejor coincide por nombre", () => {
    const suggestion = suggestProduct("ACEITE SHELL HELIX 10W40 4L X EL CAJON", products);
    assert.equal(suggestion?.product.id, "p1");
  });

  it("devuelve null cuando nada coincide lo suficiente", () => {
    assert.equal(suggestProduct("PRODUCTO INEXISTENTE XYZ", products), null);
  });
});

describe("suggestFlavor", () => {
  const flavors = [
    { id: "f1", name: "Vainilla" },
    { id: "f2", name: "Chocolate" },
  ];

  it("detecta la variante mencionada en la descripción", () => {
    assert.equal(suggestFlavor("CREATINA VAINILLA 500 G", flavors)?.id, "f1");
  });

  it("devuelve null si ninguna variante está mencionada", () => {
    assert.equal(suggestFlavor("CREATINA 500 G", flavors), null);
  });
});

describe("findSupplierInText", () => {
  it("encuentra el proveedor cuyo nombre aparece en el texto", () => {
    const suppliers = [
      { id: "s1", name: "Shell Argentina" },
      { id: "s2", name: "Castrol" },
    ];
    const found = findSupplierInText("RAZON SOCIAL: SHELL ARGENTINA SA CUIT 30-1", suppliers);
    assert.equal(found?.id, "s1");
  });

  it("devuelve null si ningún proveedor aparece", () => {
    assert.equal(findSupplierInText("sin proveedores aca", [{ id: "s1", name: "Shell" }]), null);
  });
});
