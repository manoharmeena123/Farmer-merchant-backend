import { BadRequestException, Injectable } from '@nestjs/common';
import { InventoryMovementType, Prisma } from '@prisma/client';
import { D, DecimalInput, round2, round3, round4 } from '../utils/money';

type Tx = Prisma.TransactionClient;

/** Stock value for a post-transaction quantity: exactly 0 when stock is nil, else qty * avg cost. */
function stockValueFor(newAvail: Prisma.Decimal, avgCost: Prisma.Decimal): Prisma.Decimal {
  return newAvail.eq(0) ? D(0) : round2(newAvail.mul(avgCost));
}

/** Rate for a positive stock adjustment: the supplied rate when given, else the current average cost. */
function resolveAdjustmentRate(ratePerQuintal: DecimalInput | undefined, avgCost: Prisma.Decimal): Prisma.Decimal {
  if (ratePerQuintal === undefined || ratePerQuintal === null || ratePerQuintal === '') return avgCost;
  return D(ratePerQuintal);
}

/**
 * Single source of truth for stock valuation and movement records.
 * Stock valuation uses gross purchase value (before farmer deductions); deductions are
 * accounted as commission/charge income in profit & loss reports.
 *
 * Available Stock = Opening + Purchases + Returns + signed Adjustments - Sales
 */
@Injectable()
export class StockLedgerService {
  private async getOrCreate(tx: Tx, businessId: string, productId: string) {
    return tx.inventory.upsert({
      where: { businessId_productId: { businessId, productId } },
      create: { businessId, productId },
      update: {},
    });
  }

  async applyPurchaseItem(
    tx: Tx,
    params: {
      businessId: string;
      productId: string;
      quantityQuintal: DecimalInput;
      amount: DecimalInput;
      referenceId: string;
      referenceNo?: string;
      createdById?: string;
    },
  ) {
    const inv = await this.getOrCreate(tx, params.businessId, params.productId);
    const qty = round3(params.quantityQuintal);
    const amount = round2(params.amount);
    const oldAvail = D(inv.availableStock);
    const newAvail = round3(oldAvail.plus(qty));
    const addedValue = amount;
    const currentValue = D(inv.stockValue);
    let newAvg = D(inv.avgCostRate);

    if (newAvail.gt(0)) {
      // Weighted average: total value of stock on hand before + purchase value
      const baseValue = oldAvail.gt(0) ? currentValue.plus(addedValue) : addedValue;
      const baseQty = newAvail;
      newAvg = round4(D(baseValue).div(baseQty));
    } else if (oldAvail.lte(0)) {
      newAvg = round4(D(addedValue).div(qty.gt(0) ? qty : 1));
    }

    const newStockValue = stockValueFor(newAvail, newAvg);

    await tx.inventory.update({
      where: { id: inv.id },
      data: {
        purchasedQty: { increment: qty },
        availableStock: newAvail,
        avgCostRate: newAvg,
        stockValue: newStockValue,
      },
    });

    await tx.inventoryMovement.create({
      data: {
        businessId: params.businessId,
        productId: params.productId,
        type: InventoryMovementType.PURCHASE,
        quantityQuintal: qty,
        ratePerQuintal: round2(amount.div(qty.gt(0) ? qty : 1)),
        value: amount,
        referenceType: 'PURCHASE',
        referenceId: params.referenceId,
        notes: params.referenceNo ? `Purchase ${params.referenceNo}` : 'Purchase',
        createdById: params.createdById || null,
      },
    });

    return { avgCostRate: newAvg, stockValue: newStockValue, availableStock: newAvail };
  }

  async reversePurchaseItem(
    tx: Tx,
    params: {
      businessId: string;
      productId: string;
      quantityQuintal: DecimalInput;
      referenceId: string;
      createdById?: string;
      notes?: string;
    },
  ) {
    const inv = await tx.inventory.findUnique({
      where: { businessId_productId: { businessId: params.businessId, productId: params.productId } },
    });
    if (!inv) return;
    const qty = round3(params.quantityQuintal);
    const newAvail = round3(D(inv.availableStock).minus(qty));
    if (newAvail.lt(0)) {
      throw new BadRequestException(
        'Cannot reverse this purchase because the stock has already been sold. Cancel or adjust related sales first.',
      );
    }
    const avg = D(inv.avgCostRate);
    const reversalValue = round2(qty.mul(avg));
    const newStockValue = newAvail.gt(0) ? round2(newAvail.mul(avg)) : D(0);
    const newAvg = newAvail.gt(0) ? avg : D(0);

    await tx.inventory.update({
      where: { id: inv.id },
      data: {
        purchasedQty: { decrement: qty },
        availableStock: newAvail,
        avgCostRate: newAvg,
        stockValue: newStockValue,
      },
    });

    await tx.inventoryMovement.create({
      data: {
        businessId: params.businessId,
        productId: params.productId,
        type: InventoryMovementType.PURCHASE,
        quantityQuintal: qty.negated(),
        ratePerQuintal: round2(avg),
        value: reversalValue.negated(),
        referenceType: 'PURCHASE_REVERSAL',
        referenceId: params.referenceId,
        notes: params.notes || 'Purchase reversed',
        createdById: params.createdById || null,
      },
    });
  }

  /**
   * Adjust inventory when a confirmed purchase is edited. Works on product-level
   * aggregates so multiple line items of the same product are handled together.
   */
  async replacePurchaseItem(
    tx: Tx,
    params: {
      businessId: string;
      productId: string;
      oldQuantityQuintal: DecimalInput;
      oldAmount: DecimalInput;
      newQuantityQuintal: DecimalInput;
      newAmount: DecimalInput;
      referenceId: string;
      referenceNo?: string;
      createdById?: string;
    },
  ) {
    const oldQty = round3(params.oldQuantityQuintal);
    const newQty = round3(params.newQuantityQuintal);
    const oldAmt = round2(params.oldAmount);
    const newAmt = round2(params.newAmount);
    const deltaQty = round3(newQty.minus(oldQty));
    const deltaValue = round2(newAmt.minus(oldAmt));
    if (deltaQty.isZero() && deltaValue.isZero()) return;

    const inv = await this.getOrCreate(tx, params.businessId, params.productId);
    const avail = D(inv.availableStock);
    const newAvail = round3(avail.plus(deltaQty));
    if (newAvail.lt(0)) {
      throw new BadRequestException(
        'Cannot reduce purchase quantity because the stock has already been sold. Cancel or adjust related sales first.',
      );
    }

    const currentValue = D(inv.stockValue);
    const valueBase = currentValue.plus(deltaValue);
    const newAvg = newAvail.gt(0) ? round4(valueBase.div(newAvail)) : D(0);
    const newStockValue = newAvail.gt(0) ? round2(valueBase) : D(0);

    await tx.inventory.update({
      where: { id: inv.id },
      data: {
        purchasedQty: { increment: deltaQty },
        availableStock: newAvail,
        avgCostRate: newAvg,
        stockValue: newStockValue,
      },
    });

    await tx.inventoryMovement.create({
      data: {
        businessId: params.businessId,
        productId: params.productId,
        type: InventoryMovementType.PURCHASE,
        quantityQuintal: deltaQty,
        ratePerQuintal: newQty.gt(0) ? round2(newAmt.div(newQty)) : null,
        value: deltaValue,
        referenceType: 'PURCHASE_UPDATE',
        referenceId: params.referenceId,
        notes: params.referenceNo ? `Purchase ${params.referenceNo} updated` : 'Purchase updated',
        createdById: params.createdById || null,
      },
    });
  }

  async applySaleItem(
    tx: Tx,
    params: {
      businessId: string;
      productId: string;
      quantityQuintal: DecimalInput;
      ratePerQuintal: DecimalInput;
      referenceId: string;
      referenceNo?: string;
      createdById?: string;
      allowNegativeStock?: boolean;
    },
  ) {
    const inv = await this.getOrCreate(tx, params.businessId, params.productId);
    const qty = round3(params.quantityQuintal);
    const rate = D(params.ratePerQuintal);
    const avail = D(inv.availableStock);
    const newAvail = round3(avail.minus(qty));

    if (newAvail.lt(0) && !params.allowNegativeStock) {
      throw new BadRequestException(
        `Insufficient stock: available ${avail.toString()} QTL, requested ${qty.toString()} QTL. An authorized user can allow negative stock.`,
      );
    }

    const costRate = D(inv.avgCostRate);
    const costAmount = round2(qty.mul(costRate));
    const newStockValue = stockValueFor(newAvail, costRate);

    await tx.inventory.update({
      where: { id: inv.id },
      data: {
        soldQty: { increment: qty },
        availableStock: newAvail,
        stockValue: newStockValue,
      },
    });

    await tx.inventoryMovement.create({
      data: {
        businessId: params.businessId,
        productId: params.productId,
        type: InventoryMovementType.SALE,
        quantityQuintal: qty.negated(),
        ratePerQuintal: round2(rate),
        value: round2(qty.mul(rate)),
        referenceType: 'SALE',
        referenceId: params.referenceId,
        notes: params.referenceNo ? `Sale ${params.referenceNo}` : 'Sale',
        createdById: params.createdById || null,
      },
    });

    return { costRate, costAmount };
  }

  async reverseSaleItem(
    tx: Tx,
    params: {
      businessId: string;
      productId: string;
      quantityQuintal: DecimalInput;
      referenceId: string;
      createdById?: string;
      notes?: string;
    },
  ) {
    const inv = await tx.inventory.findUnique({
      where: { businessId_productId: { businessId: params.businessId, productId: params.productId } },
    });
    if (!inv) return;
    const qty = round3(params.quantityQuintal);
    const avg = D(inv.avgCostRate);
    const newAvail = round3(D(inv.availableStock).plus(qty));
    const newStockValue = newAvail.gt(0) ? round2(newAvail.mul(avg)) : D(0);

    await tx.inventory.update({
      where: { id: inv.id },
      data: {
        soldQty: { decrement: qty },
        availableStock: newAvail,
        stockValue: newStockValue,
      },
    });

    await tx.inventoryMovement.create({
      data: {
        businessId: params.businessId,
        productId: params.productId,
        type: InventoryMovementType.RETURN,
        quantityQuintal: qty,
        ratePerQuintal: round2(avg),
        value: round2(qty.mul(avg)),
        referenceType: 'SALE_REVERSAL',
        referenceId: params.referenceId,
        notes: params.notes || 'Sale cancelled - stock returned',
        createdById: params.createdById || null,
      },
    });
  }

  async adjustStock(
    tx: Tx,
    params: {
      businessId: string;
      productId: string;
      quantityQuintal: DecimalInput;
      reason: string;
      ratePerQuintal?: DecimalInput;
      createdById?: string;
      allowNegativeStock?: boolean;
    },
  ) {
    const inv = await this.getOrCreate(tx, params.businessId, params.productId);
    const qty = round3(params.quantityQuintal);
    if (qty.isZero()) throw new BadRequestException('Adjustment quantity cannot be zero');
    const avail = D(inv.availableStock);
    const newAvail = round3(avail.plus(qty));
    if (newAvail.lt(0) && !params.allowNegativeStock) {
      throw new BadRequestException(`Adjustment would make stock negative (available ${avail.toString()} QTL)`);
    }

    let avg = D(inv.avgCostRate);
    let newStockValue: Prisma.Decimal;

    if (qty.gt(0)) {
      const rate = resolveAdjustmentRate(params.ratePerQuintal, avg);
      const currentValue = D(inv.stockValue);
      const newValue = round2(currentValue.plus(qty.mul(rate)));
      avg = newAvail.gt(0) ? round4(newValue.div(newAvail)) : D(0);
      newStockValue = round2(newAvail.mul(avg));
    } else {
      newStockValue = stockValueFor(newAvail, avg);
    }

    await tx.inventory.update({
      where: { id: inv.id },
      data: {
        adjustmentQty: { increment: qty },
        availableStock: newAvail,
        avgCostRate: avg,
        stockValue: newStockValue,
      },
    });

    await tx.inventoryMovement.create({
      data: {
        businessId: params.businessId,
        productId: params.productId,
        type: qty.gt(0) ? InventoryMovementType.ADJUSTMENT_IN : InventoryMovementType.ADJUSTMENT_OUT,
        quantityQuintal: qty,
        ratePerQuintal: round2(avg),
        value: round2(qty.abs().mul(avg)),
        referenceType: 'ADJUSTMENT',
        notes: params.reason,
        createdById: params.createdById || null,
      },
    });

    return { availableStock: newAvail, avgCostRate: avg, stockValue: newStockValue };
  }
}
