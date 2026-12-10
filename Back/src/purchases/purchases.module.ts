import { Module } from '@nestjs/common';
import { PurchasesService } from './purchases.service';
import { InvoiceExtractionService } from './invoice-extraction.service';
import { PurchasesController } from './purchases.controller';
import { PrismaModule } from '../prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [PurchasesController],
  providers: [PurchasesService, InvoiceExtractionService],
})
export class PurchasesModule {}
