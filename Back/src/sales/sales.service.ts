import { Injectable, BadRequestException } from '@nestjs/common';
import { Location, PaymentMethod } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSaleDto } from './dto/create-sale.dto';

const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

export interface ReportsFilters {
  startDate?: string;
  endDate?: string;
  location?: Location;
  paymentMethod?: PaymentMethod;
  discountCode?: string;
}

@Injectable()
export class SalesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(createSaleDto: CreateSaleDto) {
    const { productId, flavorId, quantity, paymentMethod, location, createdAt, discountCode } =
      createSaleDto;

    return this.prisma.$transaction(async (tx) => {
      if (flavorId) {
        const flavor = await tx.productFlavor.findUnique({
          where: { id: flavorId },
          include: { product: { select: { name: true, price: true } } },
        });

        if (!flavor) {
          throw new BadRequestException('Variante de producto no encontrada');
        }

        if (flavor.stockQuantity < quantity) {
          throw new BadRequestException(
            `Stock insuficiente para "${flavor.product.name} (${flavor.name})". Disponible: ${flavor.stockQuantity}, Solicitado: ${quantity}`,
          );
        }

        const price = flavor.price ?? flavor.product.price;
        let totalAmount = price * quantity;

        // FIFO cost allocation for this flavor
        let purchasePrice: number | null = null;
        let unitSalePrice: number | null = null;
        const fifoLines = await tx.purchaseOrderLine.findMany({
          where: {
            flavorId,
            remaining: { gt: 0 },
          },
          orderBy: { purchaseOrder: { receivedAt: 'asc' } },
        });

        let toConsume = quantity;
        let totalCost = 0;
        let totalSaleValue = 0;
        let hasSalePrice = false;
        for (const line of fifoLines) {
          if (toConsume <= 0) break;
          const take = Math.min(line.remaining, toConsume);
          totalCost += take * line.unitPurchasePrice;
          if (line.unitSalePrice != null) {
            totalSaleValue += take * line.unitSalePrice;
            hasSalePrice = true;
          }
          toConsume -= take;
          await tx.purchaseOrderLine.update({
            where: { id: line.id },
            data: { remaining: { decrement: take } },
          });
        }

        if (toConsume === 0 && quantity > 0) {
          purchasePrice = Math.round(totalCost / quantity);
          if (hasSalePrice) {
            unitSalePrice = Math.round(totalSaleValue / quantity);
          }
        }

        // Apply discount code if provided
        let appliedDiscountCode: string | undefined;
        if (discountCode) {
          const code = discountCode.toUpperCase();
          const discountRepo = (tx as any).discountCode ?? this.prisma.discountCode;
          const dc = await discountRepo.findUnique({ where: { code } });
          if (!dc) {
            throw new BadRequestException('Código de descuento no válido');
          }
          if (!dc.isActive) {
            throw new BadRequestException('Este código de descuento no está activo');
          }
          const now = new Date();
          if (dc.validFrom && now < dc.validFrom) {
            throw new BadRequestException('Este código de descuento aún no está vigente');
          }
          if (dc.validUntil && now > dc.validUntil) {
            throw new BadRequestException('Este código de descuento ha expirado');
          }
          if (dc.usageLimit !== null && dc.usageCount >= dc.usageLimit) {
            throw new BadRequestException('Este código de descuento ha alcanzado su límite de usos');
          }
          if (dc.minOrderAmount !== null && totalAmount < dc.minOrderAmount) {
            throw new BadRequestException(`El monto mínimo para usar este código es $${dc.minOrderAmount}`);
          }
          totalAmount = Math.round(totalAmount * (1 - dc.discountPercent / 100));
          appliedDiscountCode = code;
          await discountRepo.update({
            where: { id: dc.id },
            data: { usageCount: dc.usageCount + 1 },
          });
        }

        await tx.productFlavor.update({
          where: { id: flavorId },
          data: { stockQuantity: { decrement: quantity } },
        });

        return tx.sale.create({
          data: {
            productId,
            flavorId,
            quantity,
            totalAmount,
            purchasePrice,
            unitSalePrice,
            paymentMethod,
            location,
            discountCode: appliedDiscountCode,
            createdAt: createdAt ? new Date(createdAt) : undefined,
          },
          include: {
            product: { select: { name: true, price: true } },
            flavor: { select: { id: true, name: true } },
          },
        });
      }

      // No flavor — product-level sale (existing behavior)
      const product = await tx.product.findUnique({
        where: { id: productId },
        select: { stockQuantity: true, price: true, name: true },
      });

      if (!product) {
        throw new BadRequestException('Producto no encontrado');
      }

      if (product.stockQuantity < quantity) {
        throw new BadRequestException(
          `Stock insuficiente para "${product.name}". Disponible: ${product.stockQuantity}, Solicitado: ${quantity}`,
        );
      }

      let totalAmount = product.price * quantity;

      // FIFO cost allocation
      let purchasePrice: number | null = null;
      let unitSalePrice: number | null = null;
      const fifoLines = await tx.purchaseOrderLine.findMany({
        where: {
          productId,
          remaining: { gt: 0 },
        },
        orderBy: { purchaseOrder: { receivedAt: 'asc' } },
      });

      let toConsume = quantity;
      let totalCost = 0;
      let totalSaleValue = 0;
      let hasSalePrice = false;
      for (const line of fifoLines) {
        if (toConsume <= 0) break;
        const take = Math.min(line.remaining, toConsume);
        totalCost += take * line.unitPurchasePrice;
        if (line.unitSalePrice != null) {
          totalSaleValue += take * line.unitSalePrice;
          hasSalePrice = true;
        }
        toConsume -= take;
        await tx.purchaseOrderLine.update({
          where: { id: line.id },
          data: { remaining: { decrement: take } },
        });
      }

      if (toConsume === 0 && quantity > 0) {
        purchasePrice = Math.round(totalCost / quantity);
        if (hasSalePrice) {
          unitSalePrice = Math.round(totalSaleValue / quantity);
        }
      }

      // Apply discount code if provided
      let appliedDiscountCode: string | undefined;
      if (discountCode) {
        const code = discountCode.toUpperCase();
        const discountRepo = (tx as any).discountCode ?? this.prisma.discountCode;
        const dc = await discountRepo.findUnique({ where: { code } });
        if (!dc) {
          throw new BadRequestException('Código de descuento no válido');
        }
        if (!dc.isActive) {
          throw new BadRequestException('Este código de descuento no está activo');
        }
        const now = new Date();
        if (dc.validFrom && now < dc.validFrom) {
          throw new BadRequestException('Este código de descuento aún no está vigente');
        }
        if (dc.validUntil && now > dc.validUntil) {
          throw new BadRequestException('Este código de descuento ha expirado');
        }
        if (dc.usageLimit !== null && dc.usageCount >= dc.usageLimit) {
          throw new BadRequestException('Este código de descuento ha alcanzado su límite de usos');
        }
        if (dc.minOrderAmount !== null && totalAmount < dc.minOrderAmount) {
          throw new BadRequestException(`El monto mínimo para usar este código es $${dc.minOrderAmount}`);
        }
        totalAmount = Math.round(totalAmount * (1 - dc.discountPercent / 100));
        appliedDiscountCode = code;
        await discountRepo.update({
          where: { id: dc.id },
          data: { usageCount: dc.usageCount + 1 },
        });
      }

      await tx.product.update({
        where: { id: productId },
        data: { stockQuantity: { decrement: quantity } },
      });

      return tx.sale.create({
        data: {
          productId,
          quantity,
          totalAmount,
          purchasePrice,
          unitSalePrice,
          paymentMethod,
          location,
          discountCode: appliedDiscountCode,
          createdAt: createdAt ? new Date(createdAt) : undefined,
        },
        include: {
          product: { select: { name: true, price: true } },
          flavor: { select: { id: true, name: true } },
        },
      });
    });
  }

  private buildDateWhere(startDate?: string, endDate?: string) {
    const createdAt: any = {};
    if (startDate) {
      const start = new Date(startDate);
      if (!isNaN(start.getTime())) createdAt.gte = start;
    }
    if (endDate) {
      const end = new Date(endDate);
      if (!isNaN(end.getTime())) {
        if (endDate.length === 10) end.setUTCHours(23, 59, 59, 999);
        createdAt.lte = end;
      }
    }
    return Object.keys(createdAt).length ? createdAt : undefined;
  }

  async findAll(
    startDate?: string,
    endDate?: string,
    page: number = 1,
    limit: number = 20,
    discountCode?: string,
  ) {
    const where: any = {};
    const dateFilter = this.buildDateWhere(startDate, endDate);
    if (dateFilter) where.createdAt = dateFilter;
    if (discountCode === '__none__') {
      where.discountCode = null;
    } else if (discountCode) {
      where.discountCode = discountCode;
    }

    const skip = (page - 1) * limit;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.sale.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          product: { select: { name: true, price: true } },
          flavor: { select: { id: true, name: true } },
        },
      }),
      this.prisma.sale.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    };
  }

  async getReports(filters: ReportsFilters) {
    const where: any = {};
    const dateFilter = this.buildDateWhere(filters.startDate, filters.endDate);
    if (dateFilter) where.createdAt = dateFilter;
    if (filters.location) where.location = filters.location;
    if (filters.paymentMethod) where.paymentMethod = filters.paymentMethod;
    if (filters.discountCode === '__none__') {
      where.discountCode = null;
    } else if (filters.discountCode) {
      where.discountCode = filters.discountCode;
    }

    const sales = await this.prisma.sale.findMany({
      where,
      include: {
        product: {
          select: {
            name: true,
            price: true,
            category: { select: { id: true, name: true } },
          },
        },
        flavor: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    // --- Summary ---
    const totalRevenue = sales.reduce((s, v) => s + v.totalAmount, 0);
    const totalUnits = sales.reduce((s, v) => s + v.quantity, 0);
    const totalSales = sales.length;
    const avgTicket = totalSales > 0 ? Math.round(totalRevenue / totalSales) : 0;

    // Cost & profit (R-REP-01)
    // Net profit uses unitSalePrice from the purchase order (if available),
    // falling back to actual totalAmount for sales without purchase-level pricing.
    const totalCost = sales.reduce((sum, s) => {
      if (s.purchasePrice != null) {
        return sum + s.quantity * s.purchasePrice;
      }
      return sum;
    }, 0);
    const netProfit = sales.reduce((sum, s) => {
      if (s.unitSalePrice != null && s.purchasePrice != null) {
        return sum + s.quantity * (s.unitSalePrice - s.purchasePrice);
      }
      if (s.purchasePrice != null) {
        return sum + s.totalAmount - s.quantity * s.purchasePrice;
      }
      return sum + s.totalAmount;
    }, 0);

    // --- By location ---
    const locationMap = new Map<string, { revenue: number; count: number; units: number }>();
    for (const sale of sales) {
      const key = sale.location;
      if (!locationMap.has(key)) locationMap.set(key, { revenue: 0, count: 0, units: 0 });
      const entry = locationMap.get(key)!;
      entry.revenue += sale.totalAmount;
      entry.count += 1;
      entry.units += sale.quantity;
    }
    const revenueByLocation = Array.from(locationMap.entries()).map(([location, data]) => ({
      location,
      ...data,
    }));

    // --- By payment method ---
    const paymentMap = new Map<string, { revenue: number; count: number; units: number }>();
    for (const sale of sales) {
      const key = sale.paymentMethod;
      if (!paymentMap.has(key)) paymentMap.set(key, { revenue: 0, count: 0, units: 0 });
      const entry = paymentMap.get(key)!;
      entry.revenue += sale.totalAmount;
      entry.count += 1;
      entry.units += sale.quantity;
    }
    const revenueByPaymentMethod = Array.from(paymentMap.entries()).map(([paymentMethod, data]) => ({
      paymentMethod,
      ...data,
    }));

    // --- Top products ---
    const productMap = new Map<string, { name: string; revenue: number; units: number; salesCount: number }>();
    for (const sale of sales) {
      const key = sale.productId;
      if (!productMap.has(key)) {
        productMap.set(key, { name: sale.product.name, revenue: 0, units: 0, salesCount: 0 });
      }
      const entry = productMap.get(key)!;
      entry.revenue += sale.totalAmount;
      entry.units += sale.quantity;
      entry.salesCount += 1;
    }
    const topProducts = Array.from(productMap.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10);

    // --- Top categories ---
    const categoryMap = new Map<string, { name: string; revenue: number; units: number }>();
    for (const sale of sales) {
      const cat = sale.product.category;
      const key = cat ? String(cat.id) : 'sin-categoria';
      const name = cat ? cat.name : 'Sin categoría';
      if (!categoryMap.has(key)) categoryMap.set(key, { name, revenue: 0, units: 0 });
      const entry = categoryMap.get(key)!;
      entry.revenue += sale.totalAmount;
      entry.units += sale.quantity;
    }
    const topCategories = Array.from(categoryMap.values())
      .sort((a, b) => b.revenue - a.revenue);

    // --- Sales by day of week (0=Dom … 6=Sáb) ---
    const dowMap = new Map<number, { revenue: number; count: number; units: number }>();
    for (let i = 0; i < 7; i++) dowMap.set(i, { revenue: 0, count: 0, units: 0 });
    for (const sale of sales) {
      const dow = new Date(sale.createdAt).getDay();
      const entry = dowMap.get(dow)!;
      entry.revenue += sale.totalAmount;
      entry.count += 1;
      entry.units += sale.quantity;
    }
    // Ordenar Lun–Dom (1,2,3,4,5,6,0)
    const dowOrder = [1, 2, 3, 4, 5, 6, 0];
    const salesByDayOfWeek = dowOrder.map((day) => ({
      day,
      dayName: DAY_NAMES[day],
      ...dowMap.get(day)!,
    }));

    // --- Revenue over time (daily) ---
    const timeMap = new Map<string, { revenue: number; count: number; units: number }>();
    for (const sale of sales) {
      const date = new Date(sale.createdAt).toISOString().slice(0, 10);
      if (!timeMap.has(date)) timeMap.set(date, { revenue: 0, count: 0, units: 0 });
      const entry = timeMap.get(date)!;
      entry.revenue += sale.totalAmount;
      entry.count += 1;
      entry.units += sale.quantity;
    }
    const revenueOverTime = Array.from(timeMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, data]) => ({ date, ...data }));

    return {
      summary: { totalRevenue, totalSales, totalUnits, avgTicket, totalCost, netProfit },
      revenueByLocation,
      revenueByPaymentMethod,
      topProducts,
      topCategories,
      salesByDayOfWeek,
      revenueOverTime,
    };
  }
}
