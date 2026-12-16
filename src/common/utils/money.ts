import { Prisma } from '@prisma/client';

export type DecimalInput = string | number | Prisma.Decimal | null | undefined;
export type AnyDecimal = Prisma.Decimal;

/** Convert any numeric-like value to a Prisma.Decimal (never use JS floats for money math). */
export function D(value: DecimalInput): Prisma.Decimal {
  if (value === null || value === undefined || value === '') return new Prisma.Decimal(0);
  return new Prisma.Decimal(value);
}

export function round2(value: DecimalInput): Prisma.Decimal {
  return D(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

export function round3(value: DecimalInput): Prisma.Decimal {
  return D(value).toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP);
}

export function round4(value: DecimalInput): Prisma.Decimal {
  return D(value).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
}

export function num(value: DecimalInput): number {
  return D(value).toNumber();
}

export function sumDecimals(values: DecimalInput[]): Prisma.Decimal {
  return values.reduce<Prisma.Decimal>((acc, v) => acc.plus(D(v)), new Prisma.Decimal(0));
}

/** Round a money value to 2 decimals and return as number for API responses. */
export function moneyNum(value: DecimalInput): number {
  return round2(value).toNumber();
}

/**
 * Compute a deduction amount.
 *  PERCENTAGE  -> rate% of baseAmount
 *  FIXED       -> flat value
 *  PER_QUINTAL -> value * totalQuantity
 *  PER_BAG     -> value * totalBags
 */
export function computeChargeAmount(
  calculationType: 'PERCENTAGE' | 'FIXED' | 'PER_QUINTAL' | 'PER_BAG',
  value: DecimalInput,
  baseAmount: DecimalInput,
  totalQuantity: DecimalInput,
  totalBags: number,
): Prisma.Decimal {
  const v = D(value);
  switch (calculationType) {
    case 'PERCENTAGE':
      return round2(D(baseAmount).mul(v).div(100));
    case 'PER_QUINTAL':
      return round2(D(totalQuantity).mul(v));
    case 'PER_BAG':
      return round2(v.mul(totalBags || 0));
    case 'FIXED':
    default:
      return round2(v);
  }
}

/** Map weights between KG, QTL and TON. */
export function toKg(value: DecimalInput, unit: 'KG' | 'QTL' | 'TON' | 'BAG' | 'PIECE'): Prisma.Decimal {
  const v = D(value);
  if (unit === 'QTL') return v.mul(100);
  if (unit === 'TON') return v.mul(1000);
  return v;
}

export function kgToQuintal(kg: DecimalInput): Prisma.Decimal {
  return round3(D(kg).div(100));
}

export function qtlToKg(qtl: DecimalInput): Prisma.Decimal {
  return round3(D(qtl).mul(100));
}
