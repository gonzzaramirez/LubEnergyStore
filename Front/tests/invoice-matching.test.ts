import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeText,
  scoreNameMatch,
  suggestProduct,
  bestProductMatch,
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

describe("bestProductMatch", () => {
  it("devuelve la mejor coincidencia aunque esté por debajo del umbral de sugerencia", () => {
    const best = bestProductMatch("SHELL GENERICO", products);
    assert.ok(best);
    assert.ok(best.score < 0.5, `score=${best.score}`);
    assert.equal(suggestProduct("SHELL GENERICO", products), null);
  });

  it("devuelve null solo cuando no hay productos cargados", () => {
    assert.equal(bestProductMatch("ACEITE SHELL", []), null);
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

describe("sendas del verificador (borde)", () => {
  it("suggestProduct: umbral inclusivo en 0.5 y empate conserva el primero", () => {
    assert.equal(suggestProduct("ALPHA BETA", [{ id: "x", name: "ALPHA GAMMA" }])?.product.id, "x");
    assert.equal(suggestProduct("ALPHA BETA DELTA", [{ id: "x", name: "ALPHA GAMMA" }]), null);
    const tied = [
      { id: "first", name: "Aceite Shell" },
      { id: "second", name: "Aceite Shell" },
    ];
    assert.equal(suggestProduct("ACEITE SHELL 4L", tied)?.product.id, "first");
  });

  it("suggestFlavor: gana el match de tokens más largo; parcial no matchea", () => {
    const flavors = [
      { id: "v1", name: "Vainilla" },
      { id: "v2", name: "Vainilla Francesa" },
    ];
    assert.equal(suggestFlavor("CREATINA VAINILLA FRANCESA 500G", flavors)?.id, "v2");
    assert.equal(suggestFlavor("CREATINA VAINILLA EXTRA 500G", flavors)?.id, "v1");
  });

  it("findSupplierInText: gana el nombre más largo", () => {
    const suppliers = [
      { id: "s1", name: "Shell" },
      { id: "s2", name: "Shell Argentina SA" },
    ];
    assert.equal(findSupplierInText("SHELL ARGENTINA SA CUIT", suppliers)?.id, "s2");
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
