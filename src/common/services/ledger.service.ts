import { Injectable } from '@nestjs/common';
import { LedgerEntryType, Prisma } from '@prisma/client';
import { D, DecimalInput, round2 } from '../utils/money';

type Tx = Prisma.TransactionClient;

export interface FarmerLedgerInput {
  businessId: string;
  farmerId: string;
  transactionDate: Date;
  type: LedgerEntryType;
  referenceType?: string | null;
  referenceId?: string | null;
  description: string;
  debit?: DecimalInput;
  credit?: DecimalInput;
  createdById?: string | null;
}

export interface CustomerLedgerInput {
  businessId: string;
  customerId: string;
  transactionDate: Date;
  type: LedgerEntryType;
  referenceType?: string | null;
  referenceId?: string | null;
  description: string;
  debit?: DecimalInput;
  credit?: DecimalInput;
  createdById?: string | null;
}

/**
 * Farmer ledger: credit = amount payable to farmer (purchase), debit = payment made.
 * Running / closing balance = total credits - total debits (positive = payable to farmer).
 * Customer ledger: debit = amount receivable from customer (sale), credit = receipt received.
 * Running / closing balance = total debits - total credits (positive = customer owes merchant).
 */
@Injectable()
export class LedgerService {
  async addFarmerEntry(tx: Tx, input: FarmerLedgerInput) {
    const entry = await tx.farmerLedger.create({
      data: {
        businessId: input.businessId,
        farmerId: input.farmerId,
        transactionDate: input.transactionDate,
        type: input.type,
        referenceType: input.referenceType || null,
        referenceId: input.referenceId || null,
        description: input.description,
        debit: round2(input.debit ?? 0),
        credit: round2(input.credit ?? 0),
        createdById: input.createdById || null,
      },
    });
    await this.recalcFarmerLedger(tx, input.businessId, input.farmerId);
    return entry;
  }

  async recalcFarmerLedger(tx: Tx, businessId: string, farmerId: string) {
    const entries = await tx.farmerLedger.findMany({
      where: { businessId, farmerId },
      orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    let balance = D(0);
    for (const entry of entries) {
      balance = round2(balance.plus(entry.credit).minus(entry.debit));
      if (!D(entry.runningBalance).eq(balance)) {
        await tx.farmerLedger.update({ where: { id: entry.id }, data: { runningBalance: balance } });
      }
    }
    return balance;
  }

  async addCustomerEntry(tx: Tx, input: CustomerLedgerInput) {
    const entry = await tx.customerLedger.create({
      data: {
        businessId: input.businessId,
        customerId: input.customerId,
        transactionDate: input.transactionDate,
        type: input.type,
        referenceType: input.referenceType || null,
        referenceId: input.referenceId || null,
        description: input.description,
        debit: round2(input.debit ?? 0),
        credit: round2(input.credit ?? 0),
        createdById: input.createdById || null,
      },
    });
    await this.recalcCustomerLedger(tx, input.businessId, input.customerId);
    return entry;
  }

  async recalcCustomerLedger(tx: Tx, businessId: string, customerId: string) {
    const entries = await tx.customerLedger.findMany({
      where: { businessId, customerId },
      orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    let balance = D(0);
    for (const entry of entries) {
      balance = round2(balance.plus(entry.debit).minus(entry.credit));
      if (!D(entry.runningBalance).eq(balance)) {
        await tx.customerLedger.update({ where: { id: entry.id }, data: { runningBalance: balance } });
      }
    }
    return balance;
  }
}
