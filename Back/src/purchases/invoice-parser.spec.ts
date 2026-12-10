import {
  parseAmountToPesos,
  groupTextItemsIntoLines,
  parseInvoiceLines,
  extractInvoiceMeta,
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

    it('devuelve vacío si ningún renglón cumple el patrón', () => {
      expect(parseInvoiceLines(['', '   ', 'sin numeros aca'])).toEqual([]);
    });
  });

  describe('extractInvoiceMeta', () => {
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
