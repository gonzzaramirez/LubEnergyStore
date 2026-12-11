import {
  parseAmountToPesos,
  groupTextItemsIntoLines,
  parseInvoiceLines,
  parseInvoicePages,
  extractInvoiceMeta,
  parseVisionExtraction,
} from './invoice-parser';

describe('invoice-parser', () => {
  describe('parseAmountToPesos (formatos es-AR)', () => {
    it('parsea enteros plain', () => {
      expect(parseAmountToPesos('1500')).toBe(1500);
    });

    it('parsea miles con punto', () => {
      expect(parseAmountToPesos('1.500')).toBe(1500);
      expect(parseAmountToPesos('110.400')).toBe(110400);
    });

    it('parsea decimales con coma y redondea a pesos enteros', () => {
      expect(parseAmountToPesos('9.200,00')).toBe(9200);
      expect(parseAmountToPesos('1.234,56')).toBe(1235);
      expect(parseAmountToPesos('850,50')).toBe(851);
    });

    it('devuelve null para texto no numérico', () => {
      expect(parseAmountToPesos('abc')).toBeNull();
      expect(parseAmountToPesos('')).toBeNull();
    });
  });

  describe('groupTextItemsIntoLines', () => {
    it('agrupa items por página y cercanía de Y, ordenando por X', () => {
      const items = [
        { text: '37000', x: 500, y: 700, page: 1 },
        { text: 'ACEITE SHELL', x: 40, y: 700, page: 1 },
        { text: '2', x: 300, y: 701, page: 1 },
        { text: '18500', x: 400, y: 700, page: 1 },
        { text: 'TOTAL', x: 40, y: 650, page: 1 },
        { text: 'OTRA PAGINA', x: 40, y: 700, page: 2 },
      ];

      expect(groupTextItemsIntoLines(items)).toEqual([
        'ACEITE SHELL 2 18500 37000',
        'TOTAL',
        'OTRA PAGINA',
      ]);
    });
  });

  describe('parseInvoiceLines', () => {
    it('parsea renglones con cantidad, precio unitario y subtotal', () => {
      const lines = [
        'ACEITE SHELL HELIX 10W40 4L 2 18500 37000',
        'CASTROL GTX 20W50 12 9200,00 110400,00',
      ];

      expect(parseInvoiceLines(lines)).toEqual([
        { description: 'ACEITE SHELL HELIX 10W40 4L', quantity: 2, unitPurchasePrice: 18500, subtotal: 37000 },
        { description: 'CASTROL GTX 20W50', quantity: 12, unitPurchasePrice: 9200, subtotal: 110400 },
      ]);
    });

    it('parsea renglones con cantidad y precio unitario (sin subtotal)', () => {
      expect(parseInvoiceLines(['FILTRO MANN W868/30 5 3400'])).toEqual([
        { description: 'FILTRO MANN W868/30', quantity: 5, unitPurchasePrice: 3400, subtotal: null },
      ]);
    });

    it('ignora encabezados y totales', () => {
      const lines = [
        'FACTURA A NRO 0001-00001234',
        'ACEITE SHELL HELIX 2 18500 37000',
        'SUBTOTAL 2 18500 37000',
        'IVA 21% 7770',
        'TOTAL 44770',
      ];

      expect(parseInvoiceLines(lines)).toEqual([
        { description: 'ACEITE SHELL HELIX', quantity: 2, unitPurchasePrice: 18500, subtotal: 37000 },
      ]);
    });

    it('une una descripción partida en dos líneas cuando la continuación empieza en minúscula', () => {
      const lines = ['ACEITE SHELL HELIX 10W40 4L 2 18500 37000', 'sintetico premium x4'];

      const result = parseInvoiceLines(lines);
      expect(result).toHaveLength(1);
      expect(result[0].description).toContain('sintetico premium');
    });

    it('tolera el signo $ como token suelto entre los números', () => {
      expect(parseInvoiceLines(['ACEITE SHELL 2 $ 1500 $ 3000'])).toEqual([
        { description: 'ACEITE SHELL', quantity: 2, unitPurchasePrice: 1500, subtotal: 3000 },
      ]);
    });

    it('rechaza cantidad o precio en cero y cantidad decimal', () => {
      expect(parseInvoiceLines(['ACEITE SHELL 0 1500 0'])).toEqual([]);
      expect(parseInvoiceLines(['ACEITE SHELL 2 0 0'])).toEqual([]);
      expect(parseInvoiceLines(['ACEITE SHELL 2,5 1500 3750'])).toEqual([]);
    });

    it('formato DisFit: cantidad y unidad adelante, precio y total atrás', () => {
      const lines = [
        'Cantidad Descripción P. Unit. Total',
        '2 Un Amino Full True made 146g Sabor Lemonade 15.600,00 31.200,01',
        '8 Un DOYPACK Creatina Micronizada Neutro 300g 18.707,69 149.661,49',
        '1 Par CINTAS DE AGARRE COLOR VERDE MILITAR 14.326,89 14.326,89',
      ];

      expect(parseInvoiceLines(lines)).toEqual([
        { description: 'Amino Full True made 146g Sabor Lemonade', quantity: 2, unitPurchasePrice: 15600, subtotal: 31200 },
        { description: 'DOYPACK Creatina Micronizada Neutro 300g', quantity: 8, unitPurchasePrice: 18708, subtotal: 149661 },
        { description: 'CINTAS DE AGARRE COLOR VERDE MILITAR', quantity: 1, unitPurchasePrice: 14327, subtotal: 14327 },
      ]);
    });

    it('formato cantidad adelante sin unidad y sin total', () => {
      expect(parseInvoiceLines(['3 Un PRODUCTO X 1500,00'])).toEqual([
        { description: 'PRODUCTO X', quantity: 3, unitPurchasePrice: 1500, subtotal: null },
      ]);
      expect(parseInvoiceLines(['2 AMINO FULL 15.600,00 31.200,01'])).toEqual([
        { description: 'AMINO FULL', quantity: 2, unitPurchasePrice: 15600, subtotal: 31200 },
      ]);
    });

    it('formato Fresh: código EAN, cantidad/remitida/disponible y precios con $', () => {
      const lines = [
        'Código Descripción Cantidad Remitida Disponible P. Unitario P. Total',
        '617395134496 CREATINA MONOHIDRATO DOYPACK X 300 GR – STAR NUTRITION 10 0 10 $ 15990,00 $ 159900,00',
        '727373189675 VITAMIN GOLD X 30 CAPSULAS – GOLD NUTRITION 1 0 1 $ 9899,00 $ 9899,00',
      ];

      expect(parseInvoiceLines(lines)).toEqual([
        {
          code: '617395134496',
          description: 'CREATINA MONOHIDRATO DOYPACK X 300 GR – STAR NUTRITION',
          quantity: 10,
          unitPurchasePrice: 15990,
          subtotal: 159900,
        },
        {
          code: '727373189675',
          description: 'VITAMIN GOLD X 30 CAPSULAS – GOLD NUTRITION',
          quantity: 1,
          unitPurchasePrice: 9899,
          subtotal: 9899,
        },
      ]);
    });

    it('une una descripción partida en dos líneas (formato Fresh)', () => {
      const lines = [
        '617395130962 CITRATO DE MAGNESIO FRUTOS ROJOS X 210 GR – STAR',
        'NUTRITION 1 0 1 $ 11003,00 $ 11003,00',
      ];

      expect(parseInvoiceLines(lines)).toEqual([
        {
          code: '617395130962',
          description: 'CITRATO DE MAGNESIO FRUTOS ROJOS X 210 GR – STAR NUTRITION',
          quantity: 1,
          unitPurchasePrice: 11003,
          subtotal: 11003,
        },
      ]);
    });

    it('devuelve vacío si ningún renglón cumple el patrón', () => {
      expect(parseInvoiceLines(['', '   ', 'sin numeros aca'])).toEqual([]);
    });
  });

  describe('parseInvoicePages', () => {
    it('omite la página DUPLICADO cuando repite exactamente la ORIGINAL', () => {
      const page = ['2 Un AMINO FULL 15.600,00 31.200,01', '1 Un OTRO 100 100'];
      const result = parseInvoicePages([page, page]);

      expect(result.duplicatePages).toBe(1);
      expect(result.rows).toHaveLength(2);
    });

    it('acumula renglones de páginas distintas', () => {
      const result = parseInvoicePages([
        ['2 Un AMINO FULL 15.600,00 31.200,01'],
        ['1 Un OTRO 100 100'],
      ]);

      expect(result.duplicatePages).toBe(0);
      expect(result.rows).toHaveLength(2);
    });
  });

  describe('parseVisionExtraction (respuesta del VLM de testeo)', () => {
    it('parsea JSON con fences y redondea montos', () => {
      const content = '```json\n' + JSON.stringify({
        invoiceNumber: '0001-00006977',
        invoiceDate: '2026-12-09',
        confidence: 92,
        lines: [
          { code: '617395134496', description: 'CREATINA MONOHIDRATO DOYPACK X 300 GR - STAR NUTRITION', quantity: 10, unitPurchasePrice: 15990.0, subtotal: 159900.0 },
          { code: null, description: 'WHEY VAINILLA', quantity: 2, unitPurchasePrice: 62500.55, subtotal: null },
        ],
      }) + '\n```';

      expect(parseVisionExtraction(content)).toEqual({
        invoiceNumber: '0001-00006977',
        invoiceDate: '2026-12-09',
        confidence: 92,
        lines: [
          { code: '617395134496', description: 'CREATINA MONOHIDRATO DOYPACK X 300 GR - STAR NUTRITION', quantity: 10, unitPurchasePrice: 15990, subtotal: 159900 },
          { description: 'WHEY VAINILLA', quantity: 2, unitPurchasePrice: 62501, subtotal: null },
        ],
      });
    });

    it('descarta filas inválidas y devuelve null si no queda ninguna', () => {
      expect(parseVisionExtraction(JSON.stringify({
        lines: [
          { description: 'X', quantity: 0, unitPurchasePrice: -5 },
          { description: 'VALIDA', quantity: 'muchas', unitPurchasePrice: 100 },
        ],
      }))).toBeNull();
      expect(parseVisionExtraction('esto no es json')).toBeNull();
      expect(parseVisionExtraction(JSON.stringify({ lines: 'no-array' }))).toBeNull();
    });

    it('acota la confianza y descarta fechas imposibles', () => {
      const parsed = parseVisionExtraction(JSON.stringify({
        invoiceDate: '2026-13-40',
        confidence: 250,
        lines: [{ description: 'PRODUCTO UNO', quantity: 1, unitPurchasePrice: 100, subtotal: 100 }],
      }));
      expect(parsed?.confidence).toBe(100);
      expect(parsed?.invoiceDate).toBeUndefined();

      const fraction = parseVisionExtraction(JSON.stringify({
        confidence: 0.92,
        lines: [{ description: 'PRODUCTO UNO', quantity: 1, unitPurchasePrice: 100, subtotal: 100 }],
      }));
      expect(fraction?.confidence).toBe(92);
    });
  });

  describe('extractInvoiceMeta', () => {
    it('detecta N° y fecha en comprobantes sin la palabra FACTURA A/B', () => {
      const meta = extractInvoiceMeta([
        'Comprobante No Válido como Factura',
        'N°: 00231777',
        'Fecha: 07/07/2026',
      ]);

      expect(meta.invoiceNumber).toBe('00231777');
      expect(meta.invoiceDate).toBe('2026-07-07');
    });
    it('detecta número y fecha de factura', () => {
      const meta = extractInvoiceMeta([
        'FACTURA B N° 0002-00004567',
        'Fecha: 03/12/2026',
      ]);

      expect(meta.invoiceNumber).toBe('0002-00004567');
      expect(meta.invoiceDate).toBe('2026-12-03');
    });

    it('devuelve undefined si no encuentra número ni fecha', () => {
      expect(extractInvoiceMeta(['hola mundo'])).toEqual({});
    });
  });
});
