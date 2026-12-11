import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Query,
  BadRequestException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PurchasesService } from './purchases.service';
import { InvoiceExtractionService } from './invoice-extraction.service';
import { CreatePurchaseOrderDto } from './dto/create-purchase-order.dto';
import { Roles } from '../auth/decorators/roles.decorator';

@Controller('purchases')
@Roles('ADMIN')
export class PurchasesController {
  constructor(
    private readonly purchasesService: PurchasesService,
    private readonly invoiceExtractionService: InvoiceExtractionService,
  ) {}

  @Post()
  create(@Body() createPurchaseOrderDto: CreatePurchaseOrderDto) {
    return this.purchasesService.create(createPurchaseOrderDto);
  }

  // Extrae renglones de una factura (PDF o foto) SIN persistir nada:
  // el operador revisa/edita en el front y confirma con POST /purchases.
  @Post('extract-invoice')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  extractInvoice(
    @UploadedFile()
    file?: { buffer: Buffer; mimetype: string; originalname: string },
  ) {
    if (!file) {
      throw new BadRequestException(
        'Subí un PDF o una foto de la factura (campo "file").',
      );
    }
    return this.invoiceExtractionService.extract(file);
  }

  @Get()
  findAll(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    @Query('historical') historical?: string,
  ) {
    return this.purchasesService.findAll(
      page ? Math.max(1, parseInt(page, 10)) : 1,
      limit ? Math.min(Math.max(1, parseInt(limit, 10)), 100) : 20,
      status,
      historical === 'true' ? true : historical === 'false' ? false : undefined,
    );
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.purchasesService.findOne(id);
  }

  @Patch(':id/receive')
  receive(@Param('id') id: string) {
    return this.purchasesService.receive(id);
  }

  @Patch(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.purchasesService.cancel(id);
  }
}
