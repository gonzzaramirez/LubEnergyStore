import { BadRequestException } from '@nestjs/common';
import { InvoiceExtractionService } from './invoice-extraction.service';

describe('InvoiceExtractionService (visión AI de testeo)', () => {
  const originalFetch = global.fetch;
  const savedEnv = {
    enabled: process.env.INVOICE_VISION_ENABLED,
    key: process.env.OPENCODE_GO_API_KEY,
    model: process.env.OPENCODE_GO_VISION_MODEL,
  };
  let service: InvoiceExtractionService;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    service = new InvoiceExtractionService();
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    (global as any).fetch = originalFetch;
    for (const [name, value] of [
      ['INVOICE_VISION_ENABLED', savedEnv.enabled],
      ['OPENCODE_GO_API_KEY', savedEnv.key],
      ['OPENCODE_GO_VISION_MODEL', savedEnv.model],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    jest.clearAllMocks();
  });

  it('con visión habilitada devuelve las líneas del modelo sin pasar por OCR', async () => {
    process.env.INVOICE_VISION_ENABLED = 'true';
    process.env.OPENCODE_GO_API_KEY = 'test-key';
    delete process.env.OPENCODE_GO_VISION_MODEL;

    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                invoiceNumber: '0001-00006977',
                invoiceDate: '2026-12-09',
                confidence: 88,
                lines: [
                  {
                    code: '617395134496',
                    description: 'CREATINA MONOHIDRATO DOYPACK X 300 GR - STAR NUTRITION',
                    quantity: 10,
                    unitPurchasePrice: 15990,
                    subtotal: 159900,
                  },
                ],
              }),
            },
          },
        ],
      }),
    });

    const result = await service.extract({
      buffer: Buffer.from('fake-jpeg-bytes'),
      mimetype: 'image/jpeg',
      originalname: 'foto.jpg',
    });

    expect(result.source).toBe('vision-ai');
    expect(result.confidence).toBe(88);
    expect(result.invoiceNumber).toBe('0001-00006977');
    expect(result.lines).toEqual([
      {
        code: '617395134496',
        description: 'CREATINA MONOHIDRATO DOYPACK X 300 GR - STAR NUTRITION',
        quantity: 10,
        unitPurchasePrice: 15990,
        subtotal: 159900,
      },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer test-key');
    expect(typeof init.headers['x-opencode-session']).toBe('string');
    expect(init.headers['x-opencode-session'].length).toBeGreaterThan(0);
    const body = JSON.parse(init.body);
    expect(body.model).toBe('muse-ember-1.1-free');
    expect(body.messages[0].content[1].type).toBe('image_url');
    expect(body.messages[0].content[1].image_url.url).toContain('data:image/png;base64,');
  });

  it('rechaza formatos no soportados antes de llamar al modelo', async () => {
    process.env.INVOICE_VISION_ENABLED = 'true';
    process.env.OPENCODE_GO_API_KEY = 'test-key';

    await expect(
      service.extract({
        buffer: Buffer.from('hola'),
        mimetype: 'text/plain',
        originalname: 'factura.txt',
      }),
    ).rejects.toThrow(
      new BadRequestException(
        'Formato no soportado: subí un PDF o una foto (JPG, PNG o WEBP).',
      ),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
