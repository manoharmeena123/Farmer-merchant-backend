import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * Shared mapping of business-profile DTO fields onto Prisma BusinessUpdateInput.
 * Used by both BusinessesService (super-admin edit) and SettingsService (merchant self-edit),
 * which expose the same profile fields in their DTOs.
 */

/** Maps one optional string DTO field onto its Prisma update value. */
type StringFieldMap = { target: keyof Prisma.BusinessUpdateInput; map: (v: string) => string | null };

/** Trimmed value, or null when the field was cleared. */
const trimToNull = (v: string): string | null => v.trim() || null;
/** Trimmed + upper-cased value, or null when the field was cleared. */
const upperToNull = (v: string): string | null => v.trim().toUpperCase() || null;
/** Trimmed + upper-cased value falling back to a default when cleared. */
const upperOrDefault = (d: string) => (v: string): string => v.trim().toUpperCase() || d;
/** Trimmed value falling back to a default when cleared. */
const trimOrDefault = (d: string) => (v: string): string => v.trim() || d;

const BUSINESS_STRING_FIELDS: StringFieldMap[] = [
  { target: 'name', map: trimToNull },
  { target: 'merchantName', map: trimToNull },
  { target: 'mandiName', map: trimToNull },
  { target: 'logoUrl', map: trimToNull },
  { target: 'address', map: trimToNull },
  { target: 'mobile', map: trimToNull },
  { target: 'gstNumber', map: upperToNull },
  { target: 'panNumber', map: upperToNull },
  { target: 'currency', map: upperOrDefault('INR') },
  { target: 'defaultLanguage', map: trimOrDefault('en') },
  { target: 'invoicePrefix', map: upperOrDefault('INV') },
  { target: 'receiptPrefix', map: upperOrDefault('RCPT') },
  { target: 'purchasePrefix', map: upperOrDefault('PUR') },
  { target: 'weighmentPrefix', map: upperOrDefault('WGM') },
];

/** Financial year must look like 2026-27; anchored and per-class quantifiers keep matching linear. */
const FINANCIAL_YEAR_RE = /^\d{4}-\d{2,4}$/;

/** Builds the Prisma business update payload from the fields present in the DTO. */
export function buildBusinessProfileUpdate(dto: object): Prisma.BusinessUpdateInput {
  const data: Prisma.BusinessUpdateInput = {};
  for (const { target, map } of BUSINESS_STRING_FIELDS) {
    const v = (dto as any)[target];
    if (v !== undefined) (data as any)[target] = map(v);
  }
  const fyValue = (dto as any).financialYear;
  if (fyValue !== undefined) {
    const fy = String(fyValue).trim();
    if (!FINANCIAL_YEAR_RE.test(fy)) {
      throw new BadRequestException('Financial year must look like 2026-27');
    }
    data.financialYear = fy;
  }
  const passthrough = ['defaultWeightUnit', 'defaultCommissionRate', 'defaultMandiFeeRate', 'enableInventory', 'lowStockThreshold'] as const;
  for (const f of passthrough) {
    const v = (dto as any)[f];
    if (v !== undefined) data[f] = v;
  }
  return data;
}
