import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { POStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePurchaseOrderDto } from './dto/create-purchase-order.dto';

@Injectable()
export class PurchasesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreatePurchaseOrderDto) {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id: dto.supplierId },
    });

    if (!supplier) {
      throw new BadRequestException('Proveedor no encontrado');
    }

    if (!supplier.isActive) {
      throw new BadRequestException('El proveedor no está activo');
    }

    if (!dto.lines || dto.lines.length === 0) {
      throw new BadRequestException('Al menos una línea de producto es requerida');
    }

    const totalAmount = dto.lines.reduce(
      (sum, line) => sum + line.quantity * line.unitPurchasePrice,
      0,
    );

    // Validate each line has productId or flavorId (required for stock tracking).
    // Las compras históricas no mueven stock: pueden quedar sin vincular.
    if (!dto.historical) for (const line of dto.lines) {
      if (!line.productId && !line.flavorId) {
        throw new BadRequestException(
          `La línea "${line.productName}" debe estar vinculada a un producto o variante para actualizar el stock.`,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      return tx.purchaseOrder.create({
        data: {
          supplierId: dto.supplierId,
          notes: dto.notes,
          totalAmount,
          // Histórica: nace RECEIVED sin pasar por receive() (no toca stock
          // ni purchasePrice) y con remaining=0 (las ventas no la consumen).
          status: dto.historical ? 'RECEIVED' : undefined,
          receivedAt: dto.historical
            ? dto.invoiceDate
              ? new Date(dto.invoiceDate)
              : new Date()
            : undefined,
          isHistorical: !!dto.historical,
          invoiceNumber: dto.invoiceNumber?.trim() ? dto.invoiceNumber.trim() : null,
          invoiceDate: dto.invoiceDate ? new Date(dto.invoiceDate) : null,
          lines: {
            create: dto.lines.map((line) => ({
              productId: line.productId || null,
              flavorId: line.flavorId || null,
              productName: line.productName,
              flavorName: line.flavorName || null,
              quantity: line.quantity,
              remaining: dto.historical ? 0 : line.quantity,
              unitPurchasePrice: line.unitPurchasePrice,
              unitSalePrice: line.unitSalePrice ?? null,
            })),
          },
        },
        include: {
          supplier: true,
          lines: {
            include: { product: true, flavor: true },
          },
        },
      });
    });
  }

  async findAll(page = 1, limit = 20, status?: string, historical?: boolean) {
    const where: any = {};
    if (status) {
      where.status = status as POStatus;
    }
    if (historical !== undefined) {
      where.isHistorical = historical;
    }

    const skip = (page - 1) * limit;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.purchaseOrder.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          supplier: { select: { id: true, name: true } },
          lines: { select: { id: true } },
        },
      }),
      this.prisma.purchaseOrder.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    };
  }

  async findOne(id: string) {
    const order = await this.prisma.purchaseOrder.findUnique({
      where: { id },
      include: {
        supplier: true,
        lines: {
          include: { product: true, flavor: true },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(`Orden de compra con ID ${id} no encontrada`);
    }

    return order;
  }

  async   receive(id: string) {
    const order = await this.prisma.purchaseOrder.findUnique({
      where: { id },
      include: { lines: true },
    });

    if (!order) {
      throw new NotFoundException(`Orden de compra con ID ${id} no encontrada`);
    }

    if (order.status !== 'PENDING') {
      throw new BadRequestException(
        `Solo se pueden recibir órdenes pendientes. Estado actual: ${order.status}`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      // Claim atómico: solo la primera recepción concurrente pasa de PENDING.
      // updateMany con filtro de estado bloquea la fila; la segunda ve count=0.
      const claimed = await tx.purchaseOrder.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'RECEIVED', receivedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw new BadRequestException(
          `Solo se pueden recibir órdenes pendientes. Estado actual: ${order.status}`,
        );
      }

      for (const line of order.lines) {
        if (line.productId) {
          const updateData: any = { stockQuantity: { increment: line.quantity } };

          // La factura manda el costo, pero un 0 nunca pisa el costo vigente.
          if (line.unitPurchasePrice > 0) {
            updateData.purchasePrice = line.unitPurchasePrice;
          }

          // If a unitSalePrice was set on this line, update the product's sale price too
          if (line.unitSalePrice != null && line.unitSalePrice > 0) {
            updateData.price = line.unitSalePrice;
          }

          await tx.product.update({
            where: { id: line.productId },
            data: updateData,
          });
        }
        if (line.flavorId) {
          const flavorData: any = { stockQuantity: { increment: line.quantity } };
          if (line.unitPurchasePrice > 0) {
            flavorData.purchasePrice = line.unitPurchasePrice;
          }
          await tx.productFlavor.update({
            where: { id: line.flavorId },
            data: flavorData,
          });
        }
      }

      // remaining is already set to quantity on create — no update needed
      return tx.purchaseOrder.findUnique({
        where: { id },
        include: {
          supplier: true,
          lines: {
            include: { product: true, flavor: true },
          },
        },
      });
    });
  }

  async cancel(id: string) {
    const order = await this.prisma.purchaseOrder.findUnique({
      where: { id },
    });

    if (!order) {
      throw new NotFoundException(`Orden de compra con ID ${id} no encontrada`);
    }

    if (order.status !== 'PENDING') {
      throw new BadRequestException(
        `Solo se pueden cancelar órdenes pendientes. Estado actual: ${order.status}`,
      );
    }

    return this.prisma.purchaseOrder.update({
      where: { id },
      data: { status: 'CANCELLED' },
      include: {
        supplier: true,
        lines: {
          include: { product: true, flavor: true },
        },
      },
    });
  }
}
