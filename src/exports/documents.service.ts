import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { D, round2 } from '../common/utils/money';
import { parseDateInput, toDateOnly } from '../common/utils/dates';
import { AuthUser } from '../common/decorators/auth.decorators';
import { PdfBuilder, PdfBusinessInfo, formatDateValue, formatMoney, formatQty } from './pdf.builder';

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return [TENS[t], o ? ONES[o] : ''].filter(Boolean).join(' ');
}

function threeDigits(n: number): string {
  if (n < 100) return twoDigits(n);
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return [ONES[h], 'Hundred', rest ? twoDigits(rest) : ''].filter(Boolean).join(' ');
}

export function amountInWords(value: number): string {
  const abs = Math.abs(Number(value) || 0);
  const rupees = Math.floor(abs);
  const paise = Math.round((abs - rupees) * 100);
  let n = rupees;
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (crore) parts.push(`${threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (n) parts.push(threeDigits(n));
  let words = parts.length ? `${parts.join(' ')} Rupees` : 'Zero Rupees';
  if (paise) words += ` and ${twoDigits(paise)} Paise`;
  words += ' Only';
  return value < 0 ? `Minus ${words}` : words;
}

/** Last instant of the given date (23:59:59.999), used as an inclusive upper bound for date filters. */
function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

/** True when the ledger entry falls strictly before the requested from-date. */
function beforeFrom(e: { transactionDate: Date }, fromDate?: Date): boolean {
  return !!fromDate && e.transactionDate < fromDate;
}

/** True when the ledger entry falls strictly after the requested (end-of-day) to-date. */
function afterTo(e: { transactionDate: Date }, toDate?: Date): boolean {
  return !!toDate && e.transactionDate > toDate;
}

/** Watermark shown under the purchase receipt title; none for completed purchases. */
function purchaseSubtitle(status: string): string | undefined {
  if (status === 'CANCELLED') return 'CANCELLED';
  if (status === 'DRAFT') return 'DRAFT';
  return undefined;
}

/** Watermark shown under the payment voucher title; none for normal settled payments. */
function paymentSubtitle(status: string, isAdvance: boolean): string | undefined {
  if (status === 'CANCELLED') return 'CANCELLED';
  if (isAdvance) return 'ADVANCE';
  return undefined;
}

function businessInfo(business: any): PdfBusinessInfo {
  return {
    name: business?.name || 'Mandi Management System',
    merchantName: business?.merchantName,
    mandiName: business?.mandiName,
    address: business?.address,
    mobile: business?.mobile,
    gstNumber: business?.gstNumber,
  };
}

function statusLabel(status: string | null | undefined): string {
  if (!status) return '-';
  return status.replace(/_/g, ' ');
}

const PAYMENT_MODE_LABELS: Record<string, string> = {
  CASH: 'Cash',
  UPI: 'UPI',
  BANK_TRANSFER: 'Bank Transfer',
  NEFT_RTGS: 'NEFT / RTGS',
  CHEQUE: 'Cheque',
  OTHER: 'Other',
};

@Injectable()
export class DocumentsService {
  constructor(private readonly prisma: PrismaService) {}

  async purchaseReceipt(user: AuthUser, id: string) {
    const purchase = await this.prisma.purchase.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        business: { include: { settings: true } },
        farmer: true,
        items: { include: { product: true } },
        deductions: { orderBy: { createdAt: 'asc' } },
        weighments: { include: { operator: { select: { name: true } } } },
        createdBy: { select: { name: true } },
      },
    });
    if (!purchase) throw new NotFoundException('Purchase not found');

    const pdf = new PdfBuilder({
      title: 'Purchase Receipt',
      subtitle: purchaseSubtitle(purchase.status),
      documentNo: purchase.purchaseNo,
      business: businessInfo(purchase.business),
      meta: [
        ['Purchase No', purchase.purchaseNo],
        ['Date', formatDateValue(purchase.transactionDate)],
        ['Time', purchase.transactionTime || '-'],
        ['Prepared By', purchase.createdBy?.name || '-'],
      ],
    });

    pdf.sectionTitle('Farmer Details');
    pdf.keyValues([
      ['Farmer Name', purchase.farmer.name],
      ['Farmer ID', purchase.farmer.farmerCode],
      ['Mobile', purchase.farmer.mobile],
      ['Village', purchase.farmer.village],
      ['Vehicle No', purchase.vehicleNumber || '-'],
      ['Gate Pass No', purchase.gatePassNumber || '-'],
      ['Lot No', purchase.lotNumber || '-'],
      ['Status', statusLabel(purchase.status)],
    ]);

    pdf.sectionTitle('Purchase Items');
    pdf.table(
      [
        { header: '#', key: 'sr', width: 0.4, align: 'center' },
        { header: 'Product', key: 'product', width: 2.2 },
        { header: 'Variety / Grade', key: 'variety', width: 1.4 },
        { header: 'Qty (Qtl)', key: 'qty', width: 1, align: 'right' },
        { header: 'Bags', key: 'bags', width: 0.7, align: 'right' },
        { header: 'Rate (Rs./Qtl)', key: 'rate', width: 1.2, align: 'right' },
        { header: 'Amount (Rs.)', key: 'amount', width: 1.4, align: 'right' },
      ],
      purchase.items.map((it, i) => ({
        sr: i + 1,
        product: it.product.name,
        variety: [it.variety, it.grade].filter(Boolean).join(' / ') || '-',
        qty: formatQty(it.quantityQuintal),
        bags: it.bagCount || '-',
        rate: formatQty(it.ratePerQuintal, 2),
        amount: formatMoney(it.grossAmount),
      })),
      {
        totals: {
          product: 'Total',
          qty: formatQty(purchase.totalQuantity),
          bags: purchase.totalBags || '-',
          amount: formatMoney(purchase.grossAmount),
        },
      },
    );

    if (purchase.deductions.length) {
      pdf.sectionTitle('Deductions & Charges');
      pdf.table(
        [
          { header: 'Deduction', key: 'label', width: 2 },
          { header: 'Basis', key: 'basis', width: 1.4 },
          { header: 'Value', key: 'value', width: 1, align: 'right' },
          { header: 'Amount (Rs.)', key: 'amount', width: 1.5, align: 'right' },
        ],
        purchase.deductions.map((d) => ({
          label: d.label,
          basis: statusLabel(d.calculationType),
          value: formatQty(d.value, 2),
          amount: formatMoney(d.amount),
        })),
        { totals: { label: 'Total Deductions', amount: formatMoney(purchase.totalDeductions) } },
      );
    }

    pdf.sectionTitle('Payment Summary');
    pdf.summaryBox(
      [
        ['Gross Amount', formatMoney(purchase.grossAmount)],
        ['Total Deductions', `- ${formatMoney(purchase.totalDeductions)}`],
        ['Net Payable', formatMoney(purchase.netAmount)],
        ['Amount Paid', formatMoney(purchase.paidAmount)],
        ['Remaining Balance', formatMoney(purchase.remainingAmount)],
      ],
      { highlightLast: true },
    );
    pdf.paragraph(`Amount in words: ${amountInWords(Number(purchase.netAmount))}`, { size: 8.5, color: '#374151' });
    pdf.paragraph(`Payment Status: ${statusLabel(purchase.paymentStatus)}`, { size: 8.5, bold: true });

    if (purchase.weighments.length) {
      pdf.sectionTitle('Linked Weighments');
      pdf.table(
        [
          { header: 'Slip No', key: 'slip', width: 1.4 },
          { header: 'Vehicle', key: 'vehicle', width: 1.2 },
          { header: 'Gross (Kg)', key: 'gross', width: 1, align: 'right' },
          { header: 'Tare (Kg)', key: 'tare', width: 1, align: 'right' },
          { header: 'Net (Kg)', key: 'net', width: 1, align: 'right' },
          { header: 'Bags', key: 'bags', width: 0.7, align: 'right' },
          { header: 'Operator', key: 'operator', width: 1.2 },
        ],
        purchase.weighments.map((w) => ({
          slip: w.slipNumber,
          vehicle: w.vehicleNumber || '-',
          gross: formatQty(w.grossWeightKg),
          tare: formatQty(w.tareWeightKg),
          net: formatQty(w.netWeightKg),
          bags: w.bagCount || '-',
          operator: w.operator?.name || '-',
        })),
      );
    }

    if (purchase.status === 'CANCELLED' && purchase.cancelReason) {
      pdf.paragraph(`Cancelled on ${formatDateValue(purchase.cancelledAt)}. Reason: ${purchase.cancelReason}`, { size: 9, bold: true, color: '#B91C1C' });
    }
    if (purchase.notes) pdf.paragraph(`Notes: ${purchase.notes}`, { size: 8.5, color: '#374151' });

    const footerNote = (purchase.business as any)?.settings?.footerNote || (purchase.business as any)?.settings?.termsAndConditions;
    if (footerNote) pdf.paragraph(footerNote, { size: 8, color: '#6B7280' });
    pdf.signatureRow(['Farmer Signature', 'Weigher / Operator', 'Authorized Signatory']);

    return { buffer: await pdf.toBuffer(), fileName: `Purchase-${purchase.purchaseNo}.pdf` };
  }

  async saleInvoice(user: AuthUser, id: string) {
    const sale = await this.prisma.sale.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        business: { include: { settings: true } },
        customer: true,
        items: { include: { product: true } },
        allocations: { include: { payment: { select: { paymentNo: true, paymentDate: true, paymentMode: true } } }, orderBy: { createdAt: 'asc' } },
        createdBy: { select: { name: true } },
      },
    });
    if (!sale) throw new NotFoundException('Sale not found');

    const pdf = new PdfBuilder({
      title: 'Sales Invoice',
      subtitle: sale.status === 'CANCELLED' ? 'CANCELLED' : undefined,
      documentNo: sale.invoiceNo,
      business: businessInfo(sale.business),
      meta: [
        ['Invoice No', sale.invoiceNo],
        ['Invoice Date', formatDateValue(sale.saleDate)],
        ['Payment Status', statusLabel(sale.paymentStatus)],
        ['Prepared By', sale.createdBy?.name || '-'],
      ],
    });

    pdf.sectionTitle('Bill To');
    pdf.keyValues([
      ['Customer', sale.customer.businessName],
      ['Customer ID', sale.customer.customerCode],
      ['Contact Person', sale.customer.contactPerson || '-'],
      ['Mobile', sale.customer.mobile],
      ['GSTIN', sale.customer.gstNumber || '-'],
      ['PAN', sale.customer.panNumber || '-'],
      ['City / Village', sale.customer.villageCity || '-'],
      ['District', sale.customer.district || '-'],
    ]);

    pdf.sectionTitle('Invoice Items');
    pdf.table(
      [
        { header: '#', key: 'sr', width: 0.4, align: 'center' },
        { header: 'Product', key: 'product', width: 2.4 },
        { header: 'Grade', key: 'grade', width: 1.2 },
        { header: 'Qty (Qtl)', key: 'qty', width: 1, align: 'right' },
        { header: 'Rate (Rs./Qtl)', key: 'rate', width: 1.2, align: 'right' },
        { header: 'Amount (Rs.)', key: 'amount', width: 1.4, align: 'right' },
      ],
      sale.items.map((it, i) => ({
        sr: i + 1,
        product: it.product.name,
        grade: it.grade || '-',
        qty: formatQty(it.quantityQuintal),
        rate: formatQty(it.ratePerQuintal, 2),
        amount: formatMoney(it.grossAmount),
      })),
      { totals: { product: 'Total', qty: formatQty(sale.totalQuantity), amount: formatMoney(sale.grossAmount) } },
    );

    pdf.sectionTitle('Charges & Summary');
    pdf.table(
      [
        { header: 'Charge', key: 'charge', width: 2 },
        { header: 'Amount (Rs.)', key: 'amount', width: 1.5, align: 'right' },
      ],
      [
        { charge: 'Commission', amount: formatMoney(sale.commission) },
        { charge: 'Labour Charges', amount: formatMoney(sale.labourCharges) },
        { charge: 'Transportation Charges', amount: formatMoney(sale.transportationCharges) },
        { charge: 'Other Expenses', amount: formatMoney(sale.otherExpenses) },
      ],
      { totals: { charge: 'Total Charges', amount: formatMoney(sale.totalCharges) } },
    );

    pdf.summaryBox(
      [
        ['Gross Sales Amount', formatMoney(sale.grossAmount)],
        ['Total Charges', `- ${formatMoney(sale.totalCharges)}`],
        ['Net Sales Amount', formatMoney(sale.netAmount)],
        ['Amount Received', formatMoney(sale.receivedAmount)],
        ['Balance Due', formatMoney(sale.remainingAmount)],
      ],
      { highlightLast: true },
    );
    pdf.paragraph(`Amount in words: ${amountInWords(Number(sale.netAmount))}`, { size: 8.5, color: '#374151' });

    if (sale.allocations.length) {
      pdf.sectionTitle('Receipts Received');
      pdf.table(
        [
          { header: 'Receipt No', key: 'no', width: 1.2 },
          { header: 'Date', key: 'date', width: 1 },
          { header: 'Mode', key: 'mode', width: 1.2 },
          { header: 'Allocated Amount (Rs.)', key: 'amount', width: 1.5, align: 'right' },
        ],
        sale.allocations
          .filter((a) => a.payment)
          .map((a) => ({
            no: a.payment.paymentNo,
            date: formatDateValue(a.payment.paymentDate),
            mode: PAYMENT_MODE_LABELS[a.payment.paymentMode] || a.payment.paymentMode,
            amount: formatMoney(a.amount),
          })),
      );
    }

    if (sale.status === 'CANCELLED' && sale.cancelReason) {
      pdf.paragraph(`Cancelled on ${formatDateValue(sale.cancelledAt)}. Reason: ${sale.cancelReason}`, { size: 9, bold: true, color: '#B91C1C' });
    }
    if (sale.notes) pdf.paragraph(`Notes: ${sale.notes}`, { size: 8.5, color: '#374151' });
    const settings = (sale.business as any)?.settings;
    const terms = settings?.termsAndConditions || settings?.footerNote;
    if (terms) pdf.paragraph(terms, { size: 8, color: '#6B7280' });
    pdf.signatureRow(['Customer Signature', 'Prepared By', 'Authorized Signatory']);

    return { buffer: await pdf.toBuffer(), fileName: `Invoice-${sale.invoiceNo}.pdf` };
  }

  async paymentReceipt(user: AuthUser, id: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        business: true,
        farmer: true,
        customer: true,
        createdBy: { select: { name: true } },
        allocations: {
          include: {
            purchase: { select: { purchaseNo: true, transactionDate: true } },
            sale: { select: { invoiceNo: true, saleDate: true } },
          },
        },
      },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    const isFarmerPayment = payment.direction === 'FARMER_PAYMENT';

    const pdf = new PdfBuilder({
      title: isFarmerPayment ? 'Payment Receipt' : 'Receipt Voucher',
      subtitle: paymentSubtitle(payment.status, payment.isAdvance),
      documentNo: payment.paymentNo,
      business: businessInfo(payment.business),
      meta: [
        ['Receipt No', payment.paymentNo],
        ['Date', formatDateValue(payment.paymentDate)],
        ['Mode', PAYMENT_MODE_LABELS[payment.paymentMode] || payment.paymentMode],
        ['Reference No', payment.referenceNumber || '-'],
        ['Received / Paid By', payment.createdBy?.name || '-'],
        ['Status', statusLabel(payment.status)],
      ],
    });

    pdf.sectionTitle(isFarmerPayment ? 'Paid To Farmer' : 'Received From Customer');
    if (isFarmerPayment && payment.farmer) {
      pdf.keyValues([
        ['Farmer Name', payment.farmer.name],
        ['Farmer ID', payment.farmer.farmerCode],
        ['Mobile', payment.farmer.mobile],
        ['Village', payment.farmer.village],
        ['Bank', payment.farmer.bankName || '-'],
        ['Account', payment.farmer.bankAccountMasked || '-'],
        ['IFSC', payment.farmer.ifscCode || '-'],
        ['Aadhaar', payment.farmer.aadhaarMasked || '-'],
      ]);
    } else if (payment.customer) {
      pdf.keyValues([
        ['Customer', payment.customer.businessName],
        ['Customer ID', payment.customer.customerCode],
        ['Contact Person', payment.customer.contactPerson || '-'],
        ['Mobile', payment.customer.mobile],
        ['GSTIN', payment.customer.gstNumber || '-'],
        ['City / Village', payment.customer.villageCity || '-'],
      ]);
    }

    pdf.sectionTitle('Payment Details');
    pdf.summaryBox(
      [
        ['Amount', formatMoney(payment.amount)],
        ['Payment Mode', PAYMENT_MODE_LABELS[payment.paymentMode] || payment.paymentMode],
        ['Payment Date', formatDateValue(payment.paymentDate)],
        ['Unallocated Advance', payment.isAdvance ? 'Yes' : 'No'],
      ],
      { highlightLast: false },
    );
    pdf.paragraph(`Amount in words: ${amountInWords(Number(payment.amount))}`, { size: 8.5, color: '#374151' });

    if (payment.allocations.length) {
      pdf.sectionTitle('Settled Against');
      pdf.table(
        [
          { header: 'Document', key: 'doc', width: 1.5 },
          { header: 'Date', key: 'date', width: 1 },
          { header: 'Allocated Amount (Rs.)', key: 'amount', width: 1.5, align: 'right' },
        ],
        payment.allocations.map((a) => ({
          doc: a.purchase?.purchaseNo || a.sale?.invoiceNo || '-',
          date: formatDateValue(a.purchase?.transactionDate || a.sale?.saleDate),
          amount: formatMoney(a.amount),
        })),
      );
    }
    if (payment.notes) pdf.paragraph(`Notes: ${payment.notes}`, { size: 8.5, color: '#374151' });
    if (payment.status === 'CANCELLED') {
      pdf.paragraph(`Cancelled on ${formatDateValue(payment.cancelledAt)}. Reason: ${payment.cancelReason || '-'}`, { size: 9, bold: true, color: '#B91C1C' });
    }
    pdf.signatureRow([isFarmerPayment ? 'Payee Signature' : 'Payer Signature', 'Authorized Signatory']);

    return { buffer: await pdf.toBuffer(), fileName: `Receipt-${payment.paymentNo}.pdf` };
  }

  async weighmentSlip(user: AuthUser, id: string) {
    const record = await this.prisma.weighmentRecord.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        business: true,
        farmer: true,
        product: true,
        operator: { select: { name: true } },
        purchase: { select: { purchaseNo: true, status: true } },
      },
    });
    if (!record) throw new NotFoundException('Weighment record not found');

    const pdf = new PdfBuilder({
      title: 'Weighment Slip',
      documentNo: record.slipNumber,
      business: businessInfo(record.business),
      meta: [
        ['Slip No', record.slipNumber],
        ['Date', formatDateValue(record.weighmentDate)],
        ['Operator', record.operator?.name || '-'],
        ['Vehicle No', record.vehicleNumber || '-'],
      ],
    });

    pdf.sectionTitle('Farmer Details');
    pdf.keyValues([
      ['Farmer Name', record.farmer.name],
      ['Farmer ID', record.farmer.farmerCode],
      ['Mobile', record.farmer.mobile],
      ['Village', record.farmer.village],
      ['Product', record.product?.name || '-'],
      ['Linked Purchase', record.purchase?.purchaseNo || 'Not linked'],
    ]);

    const netQtl = D(record.netWeightKg).div(100);
    pdf.sectionTitle('Weight Details');
    pdf.table(
      [
        { header: 'Description', key: 'label', width: 2 },
        { header: 'Value', key: 'value', width: 1.5, align: 'right' },
      ],
      [
        { label: 'Gross Weight', value: `${formatQty(record.grossWeightKg)} Kg` },
        { label: 'Tare / Vehicle Weight', value: `${formatQty(record.tareWeightKg)} Kg` },
        { label: 'Net Weight', value: `${formatQty(record.netWeightKg)} Kg` },
        { label: 'Net Weight (Quintal)', value: `${formatQty(netQtl)} Qtl` },
        { label: 'Bag Count', value: `${record.bagCount || 0}` },
      ],
    );
    pdf.paragraph('Net Weight = Gross Weight - Tare Weight', { size: 8.5, color: '#6B7280' });
    if (record.notes) pdf.paragraph(`Notes: ${record.notes}`, { size: 8.5 });
    pdf.signatureRow(['Farmer / Driver Signature', 'Weighment Operator', 'Authorized Signatory']);

    return { buffer: await pdf.toBuffer(), fileName: `Weighment-${record.slipNumber}.pdf` };
  }

  async farmerLedger(user: AuthUser, farmerId: string, from?: string, to?: string) {
    const farmer = await this.prisma.farmer.findFirst({
      where: { id: farmerId, businessId: user.businessId },
      include: { business: true },
    });
    if (!farmer) throw new NotFoundException('Farmer not found');
    const all = await this.prisma.farmerLedger.findMany({
      where: { businessId: user.businessId, farmerId },
      orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const fromDate = from ? parseDateInput(from) : undefined;
    const toDateBase = to ? parseDateInput(to) : undefined;
    const toDate = toDateBase ? endOfDay(toDateBase) : undefined;

    let opening = D(0);
    const entries = all.filter((e) => !beforeFrom(e, fromDate) && !afterTo(e, toDate));
    for (const e of all) {
      if (beforeFrom(e, fromDate)) opening = opening.plus(e.credit).minus(e.debit);
    }
    opening = round2(opening);
    let running = opening;
    let totalDebit = D(0);
    let totalCredit = D(0);
    const rows = entries.map((e) => {
      running = round2(running.plus(e.credit).minus(e.debit));
      totalDebit = totalDebit.plus(e.debit);
      totalCredit = totalCredit.plus(e.credit);
      return {
        date: formatDateValue(e.transactionDate),
        particulars: e.description,
        type: statusLabel(e.type),
        debit: formatMoney(e.debit),
        credit: formatMoney(e.credit),
        balance: formatMoney(running),
      };
    });

    const pdf = new PdfBuilder({
      title: 'Farmer Ledger',
      documentNo: farmer.farmerCode,
      business: businessInfo(farmer.business),
      meta: [
        ['Farmer Name', farmer.name],
        ['Mobile', farmer.mobile],
        ['Village', farmer.village],
        ['Period', `${from ? formatDateValue(fromDate) : 'Beginning'} to ${to ? formatDateValue(toDateBase) : formatDateValue(new Date())}`],
      ],
    });
    pdf.table(
      [
        { header: 'Date', key: 'date', width: 1.1 },
        { header: 'Particulars', key: 'particulars', width: 2.8 },
        { header: 'Type', key: 'type', width: 1 },
        { header: 'Debit (Rs.)', key: 'debit', width: 1.2, align: 'right' },
        { header: 'Credit (Rs.)', key: 'credit', width: 1.2, align: 'right' },
        { header: 'Balance (Rs.)', key: 'balance', width: 1.3, align: 'right' },
      ],
      rows,
      {
        totals: {
          date: 'Total',
          debit: formatMoney(totalDebit),
          credit: formatMoney(totalCredit),
        },
      },
    );
    pdf.summaryBox(
      [
        ['Opening Balance', formatMoney(opening)],
        ['Total Debit (Payments)', formatMoney(totalDebit)],
        ['Total Credit (Purchases)', formatMoney(totalCredit)],
        ['Closing Balance', formatMoney(running)],
      ],
      { highlightLast: true },
    );
    pdf.paragraph(
      'Positive balance means amount payable to farmer; negative balance means advance paid to farmer.',
      { size: 8, color: '#6B7280' },
    );
    pdf.signatureRow(['Prepared By', 'Authorized Signatory']);

    return {
      buffer: await pdf.toBuffer(),
      fileName: `Farmer-Ledger-${farmer.farmerCode}-${toDateOnly(new Date())}.pdf`,
    };
  }

  async customerLedger(user: AuthUser, customerId: string, from?: string, to?: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId: user.businessId },
      include: { business: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    const all = await this.prisma.customerLedger.findMany({
      where: { businessId: user.businessId, customerId },
      orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const fromDate = from ? parseDateInput(from) : undefined;
    const toDateBase = to ? parseDateInput(to) : undefined;
    const toDate = toDateBase ? endOfDay(toDateBase) : undefined;

    let opening = D(0);
    const entries = all.filter((e) => !beforeFrom(e, fromDate) && !afterTo(e, toDate));
    for (const e of all) {
      if (beforeFrom(e, fromDate)) opening = opening.plus(e.debit).minus(e.credit);
    }
    opening = round2(opening);
    let running = opening;
    let totalDebit = D(0);
    let totalCredit = D(0);
    const rows = entries.map((e) => {
      running = round2(running.plus(e.debit).minus(e.credit));
      totalDebit = totalDebit.plus(e.debit);
      totalCredit = totalCredit.plus(e.credit);
      return {
        date: formatDateValue(e.transactionDate),
        particulars: e.description,
        type: statusLabel(e.type),
        debit: formatMoney(e.debit),
        credit: formatMoney(e.credit),
        balance: formatMoney(running),
      };
    });

    const pdf = new PdfBuilder({
      title: 'Customer Ledger',
      documentNo: customer.customerCode,
      business: businessInfo(customer.business),
      meta: [
        ['Customer', customer.businessName],
        ['Mobile', customer.mobile],
        ['City / Village', customer.villageCity || '-'],
        ['Period', `${from ? formatDateValue(fromDate) : 'Beginning'} to ${to ? formatDateValue(toDateBase) : formatDateValue(new Date())}`],
      ],
    });
    pdf.table(
      [
        { header: 'Date', key: 'date', width: 1.1 },
        { header: 'Particulars', key: 'particulars', width: 2.8 },
        { header: 'Type', key: 'type', width: 1 },
        { header: 'Debit (Rs.)', key: 'debit', width: 1.2, align: 'right' },
        { header: 'Credit (Rs.)', key: 'credit', width: 1.2, align: 'right' },
        { header: 'Balance (Rs.)', key: 'balance', width: 1.3, align: 'right' },
      ],
      rows,
      {
        totals: {
          date: 'Total',
          debit: formatMoney(totalDebit),
          credit: formatMoney(totalCredit),
        },
      },
    );
    pdf.summaryBox(
      [
        ['Opening Balance', formatMoney(opening)],
        ['Total Debit (Sales)', formatMoney(totalDebit)],
        ['Total Credit (Receipts)', formatMoney(totalCredit)],
        ['Closing Balance', formatMoney(running)],
      ],
      { highlightLast: true },
    );
    pdf.paragraph(
      'Positive balance means amount receivable from customer; negative balance means advance received from customer.',
      { size: 8, color: '#6B7280' },
    );
    pdf.signatureRow(['Prepared By', 'Authorized Signatory']);

    return {
      buffer: await pdf.toBuffer(),
      fileName: `Customer-Ledger-${customer.customerCode}-${toDateOnly(new Date())}.pdf`,
    };
  }
}
