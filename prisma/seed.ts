import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { hash } from 'bcryptjs';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AuthUser } from '../src/common/decorators/auth.decorators';
import { PERMISSIONS, ROLE_DEFINITIONS, permissionsForRole } from '../src/common/permissions';
import { FarmersService } from '../src/farmers/farmers.service';
import { CustomersService } from '../src/customers/customers.service';
import { ProductsService } from '../src/products/products.service';
import { WeighmentsService } from '../src/weighments/weighments.service';
import { PurchasesService } from '../src/purchases/purchases.service';
import { SalesService } from '../src/sales/sales.service';
import { PaymentsService } from '../src/payments/payments.service';
import { CommissionsService } from '../src/commissions/commissions.service';
import { ReportsService } from '../src/reports/reports.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { addDays, toDateOnly } from '../src/common/utils/dates';
import { round2 } from '../src/common/utils/money';

const today = new Date();
const day = (daysAgo: number) => toDateOnly(addDays(today, -daysAgo));

const OPENING_STOCK: Array<{ name: string; qty: number; rate: number }> = [
  { name: 'Wheat', qty: 40, rate: 2300 },
  { name: 'Soybean', qty: 15, rate: 4500 },
  { name: 'Gram', qty: 10, rate: 5000 },
  { name: 'Mustard', qty: 8, rate: 5200 },
  { name: 'Maize', qty: 20, rate: 1950 },
  { name: 'Garlic', qty: 4, rate: 8000 },
  { name: 'Onion', qty: 3, rate: 1550 },
  { name: 'Lentils', qty: 6, rate: 6000 },
];

const DEDUCTIONS = [
  { type: 'COMMISSION' as const, label: 'Commission', calculationType: 'PERCENTAGE' as const, value: 2 },
  { type: 'MANDI_FEE' as const, label: 'Mandi Fee', calculationType: 'PERCENTAGE' as const, value: 1 },
  { type: 'LABOUR' as const, label: 'Labour Charges', calculationType: 'PER_BAG' as const, value: 2 },
];

async function seed() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);

  const existingUsers = await prisma.user.count();
  if (existingUsers > 0) {
    // eslint-disable-next-line no-console
    console.log('Database already contains users. Skipping seed. Run `npm run db:reset` to wipe and reseed.');
    await app.close();
    return;
  }

  // ---------- 1. Permissions, roles and role permissions ----------
  for (const p of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: p.code },
      create: { code: p.code, module: p.module, action: p.action, description: p.description },
      update: { module: p.module, action: p.action, description: p.description },
    });
  }
  const permissions = await prisma.permission.findMany();
  const permissionIdByCode = new Map(permissions.map((p) => [p.code, p.id]));

  const roleIdByName = new Map<string, string>();
  for (const r of ROLE_DEFINITIONS) {
    const role = await prisma.role.upsert({
      where: { name: r.name },
      create: { name: r.name, label: r.label, description: r.description },
      update: { label: r.label, description: r.description },
    });
    roleIdByName.set(r.name, role.id);
    const codes = permissionsForRole(r.name).filter((c) => permissionIdByCode.has(c));
    for (const code of codes) {
      const permissionId = permissionIdByCode.get(code)!;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId } },
        create: { roleId: role.id, permissionId },
        update: {},
      });
    }
  }

  // ---------- 2. Demo business + settings ----------
  const business = await prisma.business.create({
    data: {
      name: 'Shri Krishna Krishi Mandi',
      merchantName: 'Ramesh Kumar',
      mandiName: 'Kota Krishi Upaj Mandi',
      address: 'Plot 14, Mandi Yard, Kota Road, Sangod, Kota, Rajasthan 325601',
      mobile: '9829001000',
      gstNumber: '08AABCK1234M1Z5',
      panNumber: 'AABCK1234M',
      financialYear: '2026-27',
      currency: 'INR',
      defaultLanguage: 'en',
      defaultWeightUnit: 'QTL',
      defaultCommissionRate: 2,
      defaultMandiFeeRate: 1,
      invoicePrefix: 'INV',
      receiptPrefix: 'RCPT',
      purchasePrefix: 'PUR',
      weighmentPrefix: 'WGM',
      enableInventory: true,
      lowStockThreshold: 5,
      settings: {
        create: {
          notificationPreferences: {
            paymentPending: true, paymentOverdue: true, lowStock: true, purchase: true, sale: true, dailyReport: false,
          },
          printSettings: { paperSize: 'A4', showLogo: true, showGst: true, showFooter: true, copies: 1 },
          footerNote: 'Thank you for doing business with us.',
          termsAndConditions: 'Goods once sold will not be taken back. Subject to local jurisdiction.',
          lowStockAlerts: true,
          paymentReminderDays: 7,
        },
      },
    },
  });

  // ---------- 3. Users ----------
  const passwordHash = (pwd: string) => hash(pwd, 10);
  const userSeeds: Array<{ name: string; email: string; phone: string; role: string; password: string }> = [
    { name: 'Vikram Singh', email: 'superadmin@mandi.local', phone: '9829001001', role: 'SUPER_ADMIN', password: 'Admin@123' },
    { name: 'Ramesh Kumar', email: 'merchant@mandi.local', phone: '9829001000', role: 'MERCHANT', password: 'Merchant@123' },
    { name: 'Sunita Sharma', email: 'accountant@mandi.local', phone: '9829001002', role: 'ACCOUNTANT', password: 'Accountant@123' },
    { name: 'Mahesh Yadav', email: 'weighment@mandi.local', phone: '9829001003', role: 'WEIGHMENT_OPERATOR', password: 'Weigh@123' },
    { name: 'Deepak Verma', email: 'staff@mandi.local', phone: '9829001004', role: 'STAFF', password: 'Staff@123' },
  ];
  const users: Record<string, { id: string; name: string; email: string; role: string }> = {};
  for (const u of userSeeds) {
    const created = await prisma.user.create({
      data: {
        businessId: business.id,
        name: u.name,
        email: u.email,
        phone: u.phone,
        passwordHash: await passwordHash(u.password),
        roleId: roleIdByName.get(u.role)!,
        status: 'ACTIVE',
      },
    });
    users[u.role] = { id: created.id, name: created.name, email: created.email, role: u.role };
  }

  const merchant: AuthUser = {
    id: users.MERCHANT.id, email: users.MERCHANT.email, name: users.MERCHANT.name,
    role: 'MERCHANT', businessId: business.id, permissions: permissionsForRole('MERCHANT'),
  };
  const operator: AuthUser = {
    id: users.WEIGHMENT_OPERATOR.id, email: users.WEIGHMENT_OPERATOR.email, name: users.WEIGHMENT_OPERATOR.name,
    role: 'WEIGHMENT_OPERATOR', businessId: business.id, permissions: permissionsForRole('WEIGHMENT_OPERATOR'),
  };
  const accountant: AuthUser = {
    id: users.ACCOUNTANT.id, email: users.ACCOUNTANT.email, name: users.ACCOUNTANT.name,
    role: 'ACCOUNTANT', businessId: business.id, permissions: permissionsForRole('ACCOUNTANT'),
  };

  const farmersService = app.get(FarmersService);
  const customersService = app.get(CustomersService);
  const productsService = app.get(ProductsService);
  const weighmentsService = app.get(WeighmentsService);
  const purchasesService = app.get(PurchasesService);
  const salesService = app.get(SalesService);
  const paymentsService = app.get(PaymentsService);
  const commissionsService = app.get(CommissionsService);
  const reportsService = app.get(ReportsService);
  const notificationsService = app.get(NotificationsService);

  // ---------- 4. Product categories & products ----------
  const categoryNames = ['Cereals', 'Pulses', 'Oilseeds', 'Vegetables', 'Spices'];
  const categories: Record<string, string> = {};
  for (const name of categoryNames) {
    const cat = await productsService.createCategory(merchant, { name });
    categories[name] = cat.id;
  }

  const productSeeds = [
    { key: 'Wheat', name: 'Wheat', localName: 'Gehu', category: 'Cereals', commission: 2, mandiFee: 1, market: 0.5, labour: 2, minRate: 2400, low: 15, description: 'Milling quality wheat, FAQ grade.' },
    { key: 'Soybean', name: 'Soybean', localName: 'Soyabean', category: 'Oilseeds', commission: 2, mandiFee: 1, market: 0.5, labour: 1.5, minRate: 4700, low: 10, description: 'Bold yellow soybean.' },
    { key: 'Gram', name: 'Gram', localName: 'Chana', category: 'Pulses', commission: 1.5, mandiFee: 1, market: 0.5, labour: 1.5, minRate: 5200, low: 8, description: 'Desi gram, fresh crop.' },
    { key: 'Mustard', name: 'Mustard', localName: 'Sarso', category: 'Oilseeds', commission: 2, mandiFee: 1, market: 0.5, labour: 1.5, minRate: 5400, low: 10, description: 'Mustard seed, oil content 38%+.' },
    { key: 'Maize', name: 'Maize', localName: 'Makka', category: 'Cereals', commission: 1.5, mandiFee: 1, market: 0.5, labour: 1, minRate: 2100, low: 12, description: 'Feed grade yellow maize.' },
    { key: 'Garlic', name: 'Garlic', localName: 'Lahsun', category: 'Vegetables', commission: 2.5, mandiFee: 1, market: 0.5, labour: 3, minRate: 8500, low: 5, description: 'Fresh garlic bulbs.' },
    { key: 'Onion', name: 'Onion', localName: 'Pyaz', category: 'Vegetables', commission: 2, mandiFee: 1, market: 0.5, labour: 2.5, minRate: 1800, low: 15, description: 'Red onion, medium size.' },
    { key: 'Lentils', name: 'Lentils', localName: 'Masoor Dal', category: 'Pulses', commission: 1.5, mandiFee: 1, market: 0.5, labour: 1.5, minRate: 6200, low: 6, description: 'Whole masoor lentils.' },
  ];
  const products: Record<string, { id: string; name: string; inventoryId: string }> = {};
  for (const p of productSeeds) {
    const created = await productsService.create(merchant, {
      name: p.name, localName: p.localName, categoryId: categories[p.category],
      unit: 'QTL', defaultCommissionType: 'PERCENTAGE', defaultCommissionValue: p.commission,
      defaultMandiFee: p.mandiFee, defaultMarketCharges: p.market, defaultLabourCharges: p.labour,
      minSellingRate: p.minRate, lowStockThreshold: p.low, description: p.description,
    });
    products[p.key] = { id: created.id, name: created.name, inventoryId: created.inventory!.id };
  }

  // ---------- 5. Opening stock ----------
  const openingDate = addDays(today, -45);
  for (const item of OPENING_STOCK) {
    const p = products[item.name];
    const value = round2(item.qty * item.rate);
    await prisma.inventory.update({
      where: { id: p.inventoryId },
      data: {
        openingStock: item.qty, availableStock: item.qty, avgCostRate: item.rate, stockValue: value,
      },
    });
    await prisma.inventoryMovement.create({
      data: {
        businessId: business.id, productId: p.id, type: 'OPENING',
        quantityQuintal: item.qty, ratePerQuintal: item.rate, value,
        notes: 'Opening stock as on financial year start', createdById: merchant.id, createdAt: openingDate,
      },
    });
  }

  // ---------- 6. Commission rules ----------
  await commissionsService.create(merchant, { transactionType: 'PURCHASE', chargeType: 'COMMISSION', calculationType: 'PERCENTAGE', value: 2, label: 'Commission', isActive: true });
  await commissionsService.create(merchant, { transactionType: 'PURCHASE', chargeType: 'MANDI_FEE', calculationType: 'PERCENTAGE', value: 1, label: 'Mandi Fee', isActive: true });
  await commissionsService.create(merchant, { transactionType: 'PURCHASE', chargeType: 'LABOUR', calculationType: 'PER_BAG', value: 2, label: 'Labour Charges', isActive: true });
  await commissionsService.create(merchant, { transactionType: 'PURCHASE', chargeType: 'WEIGHMENT', calculationType: 'PER_QUINTAL', value: 1, label: 'Weighment Charges', isActive: true });
  await commissionsService.create(merchant, { transactionType: 'SALE', chargeType: 'COMMISSION', calculationType: 'PERCENTAGE', value: 1, label: 'Sale Commission', isActive: true });
  await commissionsService.create(merchant, { transactionType: 'PURCHASE', chargeType: 'COMMISSION', productId: products.Garlic.id, calculationType: 'PERCENTAGE', value: 2.5, label: 'Garlic Commission', isActive: true });

  // ---------- 7. Farmers & customers ----------
  const farmerSeeds = [
    { key: 'F1', name: 'Ramesh Chandra', fatherName: 'Shri Hari Chandra', mobile: '9876543210', village: 'Kanwas', postOffice: 'Kanwas', tehsil: 'Sangod', district: 'Kota', state: 'Rajasthan', pinCode: '325601', aadhaarNumber: '123456789012', bankAccountName: 'Ramesh Chandra', bankAccountNumber: '12345678901', ifscCode: 'SBIN0001234', bankName: 'State Bank of India', regDays: 200 },
    { key: 'F2', name: 'Kailash Meena', fatherName: 'Shri Ratan Meena', mobile: '9876543211', village: 'Bambori', postOffice: 'Bambori', tehsil: 'Sangod', district: 'Kota', state: 'Rajasthan', pinCode: '325602', aadhaarNumber: '234567890123', bankAccountName: 'Kailash Meena', bankAccountNumber: '23456789012', ifscCode: 'SBIN0001234', bankName: 'State Bank of India', regDays: 180 },
    { key: 'F3', name: 'Shanti Devi', fatherName: 'Shri Ramniwas', mobile: '9876543212', village: 'Kaithoon', postOffice: 'Kaithoon', tehsil: 'Kota', district: 'Kota', state: 'Rajasthan', pinCode: '324008', aadhaarNumber: '345678901234', regDays: 150 },
    { key: 'F4', name: 'Mohan Lal', fatherName: 'Shri Bhura Lal', mobile: '9876543213', village: 'Sultanpur', postOffice: 'Sultanpur', tehsil: 'Digod', district: 'Kota', state: 'Rajasthan', pinCode: '325204', aadhaarNumber: '456789012345', regDays: 140 },
    { key: 'F5', name: 'Bhanwar Singh', fatherName: 'Shri Madan Singh', mobile: '9876543214', village: 'Borkheda', postOffice: 'Borkheda', tehsil: 'Sangod', district: 'Kota', state: 'Rajasthan', pinCode: '325601', aadhaarNumber: '567890123456', bankAccountName: 'Bhanwar Singh', bankAccountNumber: '56789012345', ifscCode: 'HDFC0001234', bankName: 'HDFC Bank', regDays: 120 },
    { key: 'F6', name: 'Geeta Bai', fatherName: 'Shri Kanhaiya Lal', mobile: '9876543215', village: 'Kanwas', postOffice: 'Kanwas', tehsil: 'Sangod', district: 'Kota', state: 'Rajasthan', pinCode: '325601', aadhaarNumber: '678901234567', regDays: 100 },
    { key: 'F7', name: 'Suresh Patidar', fatherName: 'Shri Gopal Patidar', mobile: '9876543216', village: 'Sultanpur', postOffice: 'Sultanpur', tehsil: 'Digod', district: 'Kota', state: 'Rajasthan', pinCode: '325204', aadhaarNumber: '789012345678', bankAccountName: 'Suresh Patidar', bankAccountNumber: '78901234567', ifscCode: 'ICIC0001234', bankName: 'ICICI Bank', regDays: 90 },
    { key: 'F8', name: 'Ramkishan', fatherName: 'Shri Laxminarayan', mobile: '9876543217', village: 'Digod', postOffice: 'Digod', tehsil: 'Digod', district: 'Kota', state: 'Rajasthan', pinCode: '325204', aadhaarNumber: '890123456789', regDays: 80, openingBalance: 3000 },
  ];
  const farmers: Record<string, { id: string; name: string }> = {};
  for (const f of farmerSeeds) {
    const created = await farmersService.create(merchant, {
      name: f.name, fatherName: f.fatherName, mobile: f.mobile, village: f.village,
      postOffice: f.postOffice, tehsil: f.tehsil, district: f.district, state: f.state, pinCode: f.pinCode,
      aadhaarNumber: f.aadhaarNumber, bankAccountName: f.bankAccountName, bankAccountNumber: f.bankAccountNumber,
      ifscCode: f.ifscCode, bankName: f.bankName, openingBalance: f.openingBalance,
      registrationDate: day(f.regDays),
      notes: f.openingBalance ? 'Opening balance carried forward from previous year.' : undefined,
    });
    farmers[f.key] = { id: created.id, name: created.name };
  }

  const customerSeeds = [
    { key: 'C1', businessName: 'Agarwal Traders', contactPerson: 'Mahesh Agarwal', mobile: '9829012345', villageCity: 'Kota', district: 'Kota', gstNumber: '08ABCDE1234F1Z5', panNumber: 'ABCDE1234F' },
    { key: 'C2', businessName: 'Kota Agro Mills', contactPerson: 'Suresh Jain', mobile: '9829012346', villageCity: 'Kota', district: 'Kota', gstNumber: '08ABCDF2345G1Z6', panNumber: 'ABCDF2345G' },
    { key: 'C3', businessName: 'Sharma Brothers', contactPerson: 'Anil Sharma', mobile: '9829012347', villageCity: 'Jaipur', district: 'Jaipur', gstNumber: '08ABCDG3456H1Z7', panNumber: 'ABCDG3456H', openingBalance: 5000 },
    { key: 'C4', businessName: 'National Grains Pvt Ltd', contactPerson: 'Pooja Gupta', mobile: '9829012348', villageCity: 'Indore', district: 'Indore', gstNumber: '23ABCDH4567J1Z8', panNumber: 'ABCDH4567J' },
    { key: 'C5', businessName: 'Bundi Wholesale', contactPerson: 'Rakesh Saini', mobile: '9829012349', villageCity: 'Bundi', district: 'Bundi' },
  ];
  const customers: Record<string, { id: string; name: string }> = {};
  for (const c of customerSeeds) {
    const created = await customersService.create(merchant, {
      businessName: c.businessName, contactPerson: c.contactPerson, mobile: c.mobile,
      villageCity: c.villageCity, district: c.district, gstNumber: c.gstNumber, panNumber: c.panNumber,
      openingBalance: c.openingBalance,
      notes: c.openingBalance ? 'Opening balance carried forward from previous year.' : undefined,
    });
    customers[c.key] = { id: created.id, name: created.businessName };
  }

  // ---------- 8. Weighments ----------
  const w = async (data: {
    farmer: string; product: string; vehicle: string; gross: number; tare: number; bags: number; daysAgo: number; notes?: string;
  }) => {
    const rec = await weighmentsService.create(operator, {
      farmerId: farmers[data.farmer].id, productId: products[data.product].id, vehicleNumber: data.vehicle,
      grossWeightKg: data.gross, tareWeightKg: data.tare, bagCount: data.bags,
      weighmentDate: day(data.daysAgo), notes: data.notes,
    });
    return rec.id;
  };
  const W1 = await w({ farmer: 'F1', product: 'Wheat', vehicle: 'RJ09CA1234', gross: 5200, tare: 2000, bags: 40, daysAgo: 0, notes: 'Lot A-12, fresh wheat' });
  const W2 = await w({ farmer: 'F2', product: 'Soybean', vehicle: 'RJ09CB5678', gross: 4300, tare: 1900, bags: 30, daysAgo: 0 });
  const W3 = await w({ farmer: 'F3', product: 'Maize', vehicle: 'RJ09CC4321', gross: 3900, tare: 2100, bags: 24, daysAgo: 0 });
  const W4 = await w({ farmer: 'F4', product: 'Gram', vehicle: 'RJ09CD8765', gross: 3400, tare: 1900, bags: 20, daysAgo: 10 });
  const W5 = await w({ farmer: 'F5', product: 'Mustard', vehicle: 'RJ09CE2468', gross: 4200, tare: 1800, bags: 30, daysAgo: 3 });
  const W6 = await w({ farmer: 'F6', product: 'Garlic', vehicle: 'RJ09CF1357', gross: 2500, tare: 1200, bags: 15, daysAgo: 5 });
  const W7 = await w({ farmer: 'F7', product: 'Onion', vehicle: 'RJ09CG9753', gross: 5100, tare: 2100, bags: 40, daysAgo: 4 });
  await w({ farmer: 'F1', product: 'Wheat', vehicle: 'RJ09CA1234', gross: 3000, tare: 1000, bags: 20, daysAgo: 0, notes: 'Awaiting purchase entry' });
  await w({ farmer: 'F8', product: 'Lentils', vehicle: 'RJ09CH1111', gross: 2800, tare: 1400, bags: 10, daysAgo: 15 });

  // ---------- 9. Purchases ----------
  type PurchaseRef = { id: string; purchaseNo: string; netAmount: number; farmerId: string };
  const createPurchase = async (input: {
    farmer: string; daysAgo: number; items: Array<{ product: string; qty: number; rate: number; bags: number }>;
    vehicle?: string; gatePass?: string; lot?: string; notes?: string; weighmentIds?: string[];
    amountPaid?: number; paymentMode?: 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'NEFT_RTGS' | 'CHEQUE' | 'OTHER';
    draft?: boolean;
  }): Promise<PurchaseRef> => {
    const created = await purchasesService.create(merchant, {
      farmerId: farmers[input.farmer].id,
      transactionDate: day(input.daysAgo),
      vehicleNumber: input.vehicle,
      gatePassNumber: input.gatePass,
      lotNumber: input.lot,
      notes: input.notes,
      items: input.items.map((it) => ({
        productId: products[it.product].id, quantityQuintal: it.qty, ratePerQuintal: it.rate, bagCount: it.bags,
      })),
      deductions: DEDUCTIONS,
      weighmentIds: input.weighmentIds,
      saveAsDraft: input.draft,
      amountPaid: input.amountPaid,
      paymentMode: input.paymentMode,
      paymentDate: input.amountPaid ? day(input.daysAgo) : undefined,
    });
    return { id: created.id, purchaseNo: created.purchaseNo, netAmount: Number(created.netAmount), farmerId: created.farmerId };
  };

  const P1 = await createPurchase({ farmer: 'F1', daysAgo: 0, items: [{ product: 'Wheat', qty: 32, rate: 2350, bags: 40 }], vehicle: 'RJ09CA1234', gatePass: 'GP-1001', lot: 'LOT-01', weighmentIds: [W1], amountPaid: 30000, paymentMode: 'CASH' });
  const P2 = await createPurchase({ farmer: 'F2', daysAgo: 0, items: [{ product: 'Soybean', qty: 24, rate: 4650, bags: 30 }], vehicle: 'RJ09CB5678', gatePass: 'GP-1002', lot: 'LOT-02', weighmentIds: [W2] });
  const P3 = await createPurchase({ farmer: 'F3', daysAgo: 0, items: [{ product: 'Maize', qty: 18, rate: 2050, bags: 24 }], vehicle: 'RJ09CC4321', gatePass: 'GP-1003', lot: 'LOT-03', weighmentIds: [W3] });
  const P4 = await createPurchase({ farmer: 'F2', daysAgo: 1, items: [{ product: 'Wheat', qty: 12, rate: 2380, bags: 15 }], vehicle: 'RJ09CB5678', gatePass: 'GP-0994', lot: 'LOT-98' });
  const P5 = await createPurchase({ farmer: 'F5', daysAgo: 3, items: [{ product: 'Mustard', qty: 24, rate: 5300, bags: 30 }], vehicle: 'RJ09CE2468', gatePass: 'GP-0981', lot: 'LOT-85', weighmentIds: [W5] });
  const P6 = await createPurchase({ farmer: 'F6', daysAgo: 5, items: [{ product: 'Garlic', qty: 13, rate: 8200, bags: 15 }], vehicle: 'RJ09CF1357', gatePass: 'GP-0962', lot: 'LOT-72', weighmentIds: [W6] });
  const P7 = await createPurchase({ farmer: 'F7', daysAgo: 4, items: [{ product: 'Onion', qty: 30, rate: 1750, bags: 40 }], vehicle: 'RJ09CG9753', gatePass: 'GP-0970', lot: 'LOT-76', weighmentIds: [W7] });
  const P8 = await createPurchase({ farmer: 'F4', daysAgo: 10, items: [{ product: 'Gram', qty: 15, rate: 5100, bags: 20 }], vehicle: 'RJ09CD8765', gatePass: 'GP-0845', lot: 'LOT-58', weighmentIds: [W4], notes: 'Payment pending for over a week, follow up with farmer.' });
  const P9 = await createPurchase({ farmer: 'F8', daysAgo: 15, items: [{ product: 'Lentils', qty: 8, rate: 6100, bags: 10 }], vehicle: 'RJ09CH1111', gatePass: 'GP-0800', lot: 'LOT-44' });
  const P10 = await createPurchase({ farmer: 'F3', daysAgo: 20, items: [{ product: 'Soybean', qty: 10, rate: 4600, bags: 12 }], vehicle: 'RJ09CC4321', gatePass: 'GP-0742', lot: 'LOT-31' });
  const P11 = await createPurchase({
    farmer: 'F1', daysAgo: 2,
    items: [{ product: 'Wheat', qty: 10, rate: 2360, bags: 12 }, { product: 'Gram', qty: 5, rate: 5050, bags: 6 }],
    vehicle: 'RJ09CA1234', gatePass: 'GP-0990', lot: 'LOT-90', notes: 'Multi-product purchase entry.',
  });
  const P12 = await createPurchase({ farmer: 'F8', daysAgo: 0, items: [{ product: 'Wheat', qty: 6, rate: 2320, bags: 8 }], vehicle: 'RJ09CH1111', draft: true, notes: 'Draft - awaiting weighment confirmation' });
  const P13 = await createPurchase({ farmer: 'F4', daysAgo: 25, items: [{ product: 'Maize', qty: 8, rate: 1980, bags: 10 }], vehicle: 'RJ09CD8765', notes: 'Entered twice by mistake' });
  await purchasesService.cancel(merchant, P13.id, { reason: 'Duplicate entry - cancelled by merchant' });

  // ---------- 10. Farmer payments ----------
  const payFarmer = (farmerKey: string, amount: number, mode: 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'NEFT_RTGS' | 'CHEQUE' | 'OTHER', daysAgo: number, purchase?: PurchaseRef, referenceNumber?: string, notes?: string) =>
    paymentsService.create(accountant, {
      direction: 'FARMER_PAYMENT', farmerId: farmers[farmerKey].id, purchaseId: purchase?.id,
      amount, paymentMode: mode, paymentDate: day(daysAgo), referenceNumber, notes,
    });

  await payFarmer('F2', P2.netAmount, 'BANK_TRANSFER', 0, P2, 'NEFT2400115', `Full settlement of purchase ${P2.purchaseNo}`);
  await payFarmer('F2', P4.netAmount, 'UPI', 1, P4, 'UPI-778812', `Full settlement of purchase ${P4.purchaseNo}`);
  await payFarmer('F5', 60000, 'UPI', 3, P5, 'UPI-664410', `Part payment for purchase ${P5.purchaseNo}`);
  await payFarmer('F6', P6.netAmount, 'CASH', 5, P6, undefined, `Full settlement of purchase ${P6.purchaseNo}`);
  await payFarmer('F7', 20000, 'CASH', 4, P7, undefined, `Part payment for purchase ${P7.purchaseNo}`);
  await payFarmer('F8', P9.netAmount, 'CASH', 15, P9, undefined, `Full settlement of purchase ${P9.purchaseNo}`);
  await payFarmer('F3', P10.netAmount, 'NEFT_RTGS', 20, P10, 'NEFT2309551', `Full settlement of purchase ${P10.purchaseNo}`);
  await payFarmer('F1', 15000, 'UPI', 2, P11, 'UPI-551209', `Part payment for purchase ${P11.purchaseNo}`);
  await payFarmer('F3', 5000, 'CASH', 0, undefined, undefined, 'Advance payment for upcoming soybean purchase');

  // ---------- 11. Sales ----------
  const saleSeeds = [
    {
      customer: 'C1', daysAgo: 0, items: [{ product: 'Wheat', qty: 25, rate: 2650 }, { product: 'Soybean', qty: 8, rate: 4900 }],
      charges: { commission: 1500, labourCharges: 400, transportationCharges: 1200 },
      amountReceived: 50000, paymentMode: 'BANK_TRANSFER' as const, reference: 'RTGS-99120', notes: 'Regular buyer, delivery at Kota yard.',
    },
    {
      customer: 'C2', daysAgo: 0, items: [{ product: 'Maize', qty: 15, rate: 2250 }],
      charges: { commission: 500, labourCharges: 200 }, amountReceived: 0,
    },
    {
      customer: 'C4', daysAgo: 0, items: [{ product: 'Garlic', qty: 5, rate: 9200 }, { product: 'Lentils', qty: 4, rate: 6800 }],
      charges: { commission: 1000, transportationCharges: 800 }, amountReceived: 0, notes: 'Goods dispatched via transport.',
    },
    {
      customer: 'C3', daysAgo: 2, items: [{ product: 'Mustard', qty: 20, rate: 5800 }],
      charges: { commission: 2000, labourCharges: 500, transportationCharges: 1500 },
      amountReceived: 70000, paymentMode: 'UPI' as const, reference: 'UPI-330192',
    },
    {
      customer: 'C5', daysAgo: 5, items: [{ product: 'Onion', qty: 25, rate: 2000 }],
      charges: { commission: 500, labourCharges: 300 }, amountReceived: 49200, paymentMode: 'CASH' as const,
    },
    {
      customer: 'C1', daysAgo: 8, items: [{ product: 'Gram', qty: 12, rate: 5500 }],
      charges: { commission: 1200, transportationCharges: 800 },
      amountReceived: 40000, paymentMode: 'BANK_TRANSFER' as const, reference: 'NEFT240122',
    },
    {
      customer: 'C2', daysAgo: 12, items: [{ product: 'Wheat', qty: 30, rate: 2700 }],
      charges: { commission: 1500, transportationCharges: 1000 },
      amountReceived: 30000, paymentMode: 'CASH' as const,
    },
    {
      customer: 'C4', daysAgo: 15, items: [{ product: 'Soybean', qty: 20, rate: 5100 }],
      charges: { commission: 2000, labourCharges: 600, transportationCharges: 1500 }, amountReceived: 0,
    },
    {
      customer: 'C3', daysAgo: 20, items: [{ product: 'Maize', qty: 10, rate: 2300 }],
      charges: { commission: 300, transportationCharges: 200 }, amountReceived: 0,
    },
    {
      customer: 'C2', daysAgo: 1, items: [{ product: 'Wheat', qty: 8, rate: 2680 }],
      charges: { commission: 300, transportationCharges: 200 }, amountReceived: 0,
    },
  ];
  const sales: Array<{ id: string; invoiceNo: string; netAmount: number }> = [];
  for (const s of saleSeeds) {
    const created = await salesService.create(merchant, {
      customerId: customers[s.customer].id, saleDate: day(s.daysAgo),
      items: s.items.map((it) => ({ productId: products[it.product].id, quantityQuintal: it.qty, ratePerQuintal: it.rate })),
      commission: s.charges.commission, labourCharges: s.charges.labourCharges,
      transportationCharges: s.charges.transportationCharges, otherExpenses: 0,
      amountReceived: s.amountReceived,
      paymentMode: s.paymentMode, paymentDate: s.amountReceived ? day(s.daysAgo) : undefined,
      transactionRef: s.reference, notes: s.notes,
    });
    sales.push({ id: created.id, invoiceNo: created.invoiceNo, netAmount: Number(created.netAmount) });
  }

  // ---------- 12. Customer receipts ----------
  const receiveFromCustomer = (customerKey: string, amount: number, mode: 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'NEFT_RTGS' | 'CHEQUE' | 'OTHER', daysAgo: number, sale: (typeof sales)[number], referenceNumber?: string, notes?: string) =>
    paymentsService.create(accountant, {
      direction: 'CUSTOMER_RECEIPT', customerId: customers[customerKey].id, saleId: sale.id,
      amount, paymentMode: mode, paymentDate: day(daysAgo), referenceNumber, notes,
    });
  await receiveFromCustomer('C4', sales[2].netAmount, 'BANK_TRANSFER', 0, sales[2], 'RTGS-55231', `Full receipt against invoice ${sales[2].invoiceNo}`);
  await receiveFromCustomer('C2', 15000, 'CASH', 0, sales[1], undefined, `Part receipt against invoice ${sales[1].invoiceNo}`);
  await receiveFromCustomer('C3', sales[8].netAmount, 'UPI', 18, sales[8], 'UPI-90115', `Full receipt against invoice ${sales[8].invoiceNo}`);

  // ---------- 13. Expenses ----------
  const expenses = [
    { category: 'Labour', description: 'Loading and unloading charges at yard', amount: 2500, expenseDate: day(0), paymentMode: 'CASH' as const },
    { category: 'Office Supplies', description: 'Stationery and receipt rolls', amount: 900, expenseDate: day(3), paymentMode: 'CASH' as const },
    { category: 'Electricity', description: 'Mandi office electricity bill', amount: 4200, expenseDate: day(5), paymentMode: 'BANK_TRANSFER' as const, referenceNumber: 'BIL-7721' },
    { category: 'Transport', description: 'Diesel for pickup vehicle', amount: 1800, expenseDate: day(10), paymentMode: 'CASH' as const },
    { category: 'Maintenance', description: 'Weighbridge calibration', amount: 1500, expenseDate: day(15), paymentMode: 'UPI' as const, referenceNumber: 'UPI-220145' },
  ];
  for (const e of expenses) {
    await reportsService.createExpense(merchant, e);
  }

  // ---------- 14. Notifications ----------
  await prisma.notification.create({
    data: {
      businessId: business.id,
      title: 'Welcome to Mandi Management System',
      message: 'Your demo data is ready. Explore the dashboard, record a purchase or generate a daily report to get started.',
      type: 'REPORT', link: '/dashboard',
    },
  });
  const refreshed = await notificationsService.refresh(merchant);

  // Keep the notification centre focused: earlier transactional noise is marked read,
  // while overdue/payment/low-stock alerts and the welcome message remain unread.
  await prisma.notification.updateMany({
    where: {
      businessId: business.id,
      isRead: false,
      type: { in: ['PURCHASE', 'SALES', 'TRANSACTION', 'PAYMENT_PENDING'] },
    },
    data: { isRead: true },
  });

  // ---------- 15. Subtle status adjustments for demo realism ----------
  // Mark one of the welcome/purchase notifications as already read for the merchant.
  const firstUnread = await prisma.notification.findFirst({
    where: { businessId: business.id, isRead: false }, orderBy: { createdAt: 'asc' },
  });
  if (firstUnread) {
    await prisma.notification.update({ where: { id: firstUnread.id }, data: { isRead: true } });
  }

  // ---------- Summary ----------
  const [farmerCount, customerCount, productCount, purchaseCount, saleCount, paymentCount] = await Promise.all([
    prisma.farmer.count({ where: { businessId: business.id } }),
    prisma.customer.count({ where: { businessId: business.id } }),
    prisma.product.count({ where: { businessId: business.id } }),
    prisma.purchase.count({ where: { businessId: business.id } }),
    prisma.sale.count({ where: { businessId: business.id } }),
    prisma.payment.count({ where: { businessId: business.id } }),
  ]);

  // eslint-disable-next-line no-console
  console.log('\nSeed completed successfully');
  // eslint-disable-next-line no-console
  console.log('----------------------------------------');
  // eslint-disable-next-line no-console
  console.log(`Business: ${business.name} (${business.financialYear})`);
  // eslint-disable-next-line no-console
  console.log(`Farmers: ${farmerCount}, Customers: ${customerCount}, Products: ${productCount}`);
  // eslint-disable-next-line no-console
  console.log(`Purchases: ${purchaseCount}, Sales: ${saleCount}, Payments: ${paymentCount}`);
  // eslint-disable-next-line no-console
  console.log(`Notifications generated: ${refreshed.created} (unread: ${refreshed.unreadCount})`);
  // eslint-disable-next-line no-console
  console.log('\nDemo credentials:');
  for (const u of userSeeds) {
    // eslint-disable-next-line no-console
    console.log(`  ${u.role.padEnd(19)} ${u.email.padEnd(26)} ${u.password}`);
  }
  // eslint-disable-next-line no-console
  console.log('');

  await app.close();
}

seed().catch(async (err) => {
  // eslint-disable-next-line no-console
  console.error('Seed failed:', err);
  process.exit(1);
});
