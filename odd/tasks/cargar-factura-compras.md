# Cargar factura de compras (PDF/foto) con extracción asistida

Objetivo: subir el PDF o una foto de una factura de compras, extraer los renglones, revisarlos/editables contra el stock cargado y al confirmar sumar stock y costo real.
Rama: `feat/cargar-factura-compras` (desde `development`). Delivery: `ask-on-risk` (default). Tests: Back Jest (`npm test`), Front `node --test`.

## Specs

- S1: "quiero agregar una feature para cargar fotos o pdf de facturas de compras de productos" — el administrador sube un archivo PDF o foto (JPG/PNG) desde el panel web.
- S2: "asi el sistema automaticamente reconoce los productos, matchea con el stock por nombre cargado" — la extracción sugiere el producto cargado que mejor coincide por nombre; la sugerencia es editable.
- S3: "asi tenemos el historial de compras, se suma al stock, se pone el precio de compra de costo asi podemos tener la ganancia real" — al confirmar se crea la orden de compra existente, se suma `stockQuantity` y se actualiza `purchasePrice` del producto/variante con el precio de la factura.
- S4: "mi idea es algo simple, subir pdf o subir foto. que el sistema web extraiga todo, pero no es la nota final. El cliente que usa el sistema controla todo, es como para aligerar un paso. solo lo revisa, edita y el confirma todo." — la extracción es solo una ayuda/pre-carga: nada mueve stock sin revisión, edición y confirmación humana en pantalla.
- S5: "quiero algo que ande lo mejor posible, sea liviano y obviamente 100% gratis" / "todo librerias de nest y next nomas" — solo librerías npm gratuitas dentro del stack NestJS/Next.js existente; sin servicios pagos ni contenedores Python en v1 (Docling queda como evolución opcional futura).
- Assumption: v1 no migra el schema; número de factura y fecha detectados se guardan en el campo `notes` existente de la orden.

## Tasks

- T1: Backend — extracción (`pdfjs-dist` capa de texto + `tesseract.js` spa para fotos/PDF escaneados) y parser de renglones ES-AR; endpoint ADMIN de extracción sin persistir. Route: inline. Links: S1, S2, S4, S5. Status: done — parser 12/12, purchases 35/35, build OK; smoke real PDF-texto y OCR-imagen con renglones/número/fecha exactos sobre factura sintética.
- T2: Backend — `receive` actualiza `purchasePrice` (producto y variante) y `create` persiste `unitSalePrice`; tests RED/GREEN junto a la suite existente de purchases. Route: inline. Links: S3. Risk: item 1 (datos/stock). Status: done — RED 5 failed/11 passed → GREEN 16/16 (`purchases.service.spec.ts`).
- T3: Front — página de carga de factura: upload, llamado de extracción, tabla editable de renglones con match sugerido por nombre, proveedor seleccionable, confirmar = crear orden + recibir. Route: inline. Links: S1-S6. Status: done — matching 20/20 con tests existentes, `next build` OK con ruta `/dashboard/compras/cargar-factura`.
- T4: Verificación — builds front/back, suites Jest + node:test, smoke manual de extracción con factura de ejemplo; verificador independiente por Risk item 1 al cierre. Route: inline + verifier. Links: S1-S5. Status: pending.

## Log

- L1 (2026-12-10): "Hola. quiero agregar una feature para cargar fotos o pdf de facturas de compras de productos, asi el sistema automaticamente reconoce los productos, matchea con el stock por nombre cargado y asi tenemos el historial de compras, se suma al stock, se pone el precio de compra de costo asi podemos tener la ganancia real. Que tecnologias podemos usar para esto? un lector que lea imagen y pdf hay opensoruce? tengo todo el proyecto back front y bd en vps. algo selfhosted liviano y bueno? alguna libreria? investiga la mejor opcion y alternativa para lograr el cometido"
- L2 (2026-12-10): "si mi idea es algo simple, subir pdf o subir foto. que el sistema web extraiga todo, pero no es la nota final. El cliente que usa el sistema controla todo, es como para aligerar un paso. solo lo revisa, edita y el confirma todo. es una ayuda mas, por eso quiero algo que ande lo mejor posible, sea liviano y obviamente 100% gratis, la vps esta para hostear algo si es necesario o sino todo librerias de nest y next nomas. nunca hice algo asi asi que yo sigo tu recomendacion"
- L3: Investigación previa (sesión): se evaluaron Docling/PaddleOCR/VLMs/cloud; con revisión humana obligatoria alcanza capa liviana TypeScript. Mapeo: `create` no mueve stock, solo `receive`; nadie escribe `purchasePrice`; `create` omite `unitSalePrice` al persistir. Decisión: extracción en Nest (`pdfjs-dist` + `tesseract.js`), cero Python en v1, reutilizar `PurchaseOrder` como historial.
- L4: T2 done. RED observado (5 failed, 11 passed) → GREEN 16/16 en `purchases.service.spec.ts`. `receive` ahora escribe `purchasePrice` en Product/ProductFlavor y `create` persiste `unitSalePrice`.
- L5: T1 done. `POST /purchases/extract-invoice` (ADMIN, multipart `file`, 10 MB) devuelve `{source, confidence, invoiceNumber, invoiceDate, lines[], warnings, rawText}` sin tocar la DB. PDF con texto → pdf.js; sin texto → render @napi-rs/canvas + OCR `spa`; foto → OCR directo. Worker Tesseract serializado y reutilizado. Smoke (script temporario ya borrado): ambos caminos extrajeron exactos los 2 renglones, factura y fecha de una factura sintética.
- L6: T3 done. Nueva página `Front/app/dashboard/compras/cargar-factura` + botón "Cargar factura" en el listado. Flujo: dropzone/subir → extracción → renglones editables (producto buscable con sugerencia por nombre ya elegida si score ≥0,5, variante detectada, cant./precios editables, proveedor y n°/fecha pre-cargados editables) → "Confirmar compra y sumar al stock" = `createPurchase` + `receivePurchase`. Nada se persiste antes de confirmar; renglón sin producto vinculado bloquea el envío. Matching en `Front/lib/invoice-matching.ts` con tests `node:test` (RED→GREEN).
- Next: T4 verificación integral (suites completas back/front, builds, smoke E2E HTTP si es viable sin DB real, verificador independiente por Risk item 1).
