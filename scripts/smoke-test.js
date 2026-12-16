/* eslint-disable no-console */
/**
 * End-to-end API smoke test. Requires the backend to be running and seeded.
 *   node scripts/smoke-test.js
 */
const BASE = process.env.API_URL || 'http://localhost:4000/api';

let passed = 0;
let failed = 0;

function assert(cond, label, extra) {
  if (cond) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${label}${extra ? ` -> ${extra}` : ''}`);
  }
}

async function request(method, path, opts = {}) {
  const headers = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const contentType = res.headers.get('content-type') || '';
  let data = null;
  if (opts.binary) {
    const buf = Buffer.from(await res.arrayBuffer());
    data = buf;
  } else if (contentType.includes('application/json')) {
    data = await res.json();
  } else {
    data = await res.text();
  }
  return { status: res.status, ok: res.ok, data, contentType, headers: res.headers };
}

async function login(email, password) {
  const res = await request('POST', '/auth/login', { body: { email, password } });
  if (!res.ok) throw new Error(`Login failed for ${email}: ${JSON.stringify(res.data)}`);
  return res.data;
}

async function main() {
  console.log(`\nAPI smoke test against ${BASE}\n`);

  // ---------- Health & auth ----------
  console.log('Health & auth');
  const health = await request('GET', '/health');
  assert(health.status === 200 && health.data.status === 'ok', 'GET /health');

  const merchantLogin = await login('merchant@mandi.local', 'Merchant@123');
  const token = merchantLogin.accessToken;
  assert(!!token && merchantLogin.user.role === 'MERCHANT', 'Merchant login');
  assert(merchantLogin.user.permissions.includes('purchases.write'), 'Merchant permissions include purchases.write');

  const me = await request('GET', '/auth/me', { token });
  assert(me.status === 200 && me.data.email === 'merchant@mandi.local', 'GET /auth/me');

  const staffLogin = await login('staff@mandi.local', 'Staff@123');
  assert(staffLogin.user.role === 'STAFF', 'Staff login');

  const weighLogin = await login('weighment@mandi.local', 'Weigh@123');
  const denied = await request('GET', '/reports/overview', { token: weighLogin.accessToken });
  assert(denied.status === 403, 'RBAC blocks Weighment Operator from reports', `status ${denied.status}`);

  const superLogin = await login('superadmin@mandi.local', 'Admin@123');
  const superToken = superLogin.accessToken;
  assert(superLogin.user.role === 'SUPER_ADMIN', 'Super Admin login');

  // ---------- Dashboard ----------
  console.log('\nDashboard');
  const stats = await request('GET', '/dashboard/stats', { token });
  assert(stats.status === 200 && stats.data.stats.totalFarmers === 8, 'GET /dashboard/stats farmers=8', stats.status);
  assert(stats.data.charts.dailyPurchaseSales.length === 14, 'Dashboard daily chart has 14 days');
  assert(stats.data.stats.todayPurchases.count >= 3, 'Today purchases populated', JSON.stringify(stats.data.stats.todayPurchases));
  assert(stats.data.stats.todaySales.count >= 3, 'Today sales populated', JSON.stringify(stats.data.stats.todaySales));
  assert(Array.isArray(stats.data.recentActivities) && stats.data.recentActivities.length > 0, 'Recent activities present');

  const search = await request('GET', '/search?q=ram', { token });
  assert(search.status === 200 && Array.isArray(search.data.farmers), 'GET /search');

  // ---------- Farmers ----------
  console.log('\nFarmers');
  const farmers = await request('GET', '/farmers?page=1&limit=5', { token });
  assert(farmers.status === 200 && farmers.data.data.length === 5 && farmers.data.meta.total === 8, 'GET /farmers');
  const farmerId = farmers.data.data[0].id;
  const farmerOpts = await request('GET', '/farmers/options', { token });
  assert(farmerOpts.status === 200 && farmerOpts.data.data.length === 8, 'GET /farmers/options');
  const farmer = await request('GET', `/farmers/${farmerId}`, { token });
  assert(farmer.status === 200 && !!farmer.data.financialSummary, 'GET /farmers/:id detail');
  const farmerLedger = await request('GET', `/farmers/${farmerId}/ledger`, { token });
  assert(farmerLedger.status === 200 && Array.isArray(farmerLedger.data.entries), 'GET /farmers/:id/ledger');
  const farmerPayments = await request('GET', `/farmers/${farmerId}/payments`, { token });
  assert(farmerPayments.status === 200, 'GET /farmers/:id/payments');

  // ---------- Products ----------
  console.log('\nProducts');
  const products = await request('GET', '/products?page=1&limit=20', { token });
  assert(products.status === 200 && products.data.meta.total === 8, 'GET /products');
  const productId = products.data.data[0].id;
  const product = await request('GET', `/products/${productId}`, { token });
  assert(product.status === 200 && !!product.data.inventory, 'Product includes inventory');
  const cats = await request('GET', '/product-categories', { token });
  assert(cats.status === 200 && cats.data.data.length === 5, 'GET /product-categories');

  // ---------- Customers ----------
  console.log('\nCustomers');
  const customers = await request('GET', '/customers?page=1&limit=5', { token });
  assert(customers.status === 200 && customers.data.meta.total === 5, 'GET /customers');
  const customerId = customers.data.data[0].id;
  const customerOpts = await request('GET', '/customers/options', { token });
  assert(customerOpts.status === 200 && customerOpts.data.data.length === 5, 'GET /customers/options');
  const customer = await request('GET', `/customers/${customerId}`, { token });
  assert(customer.status === 200, 'GET /customers/:id');
  const customerLedger = await request('GET', `/customers/${customerId}/ledger`, { token });
  assert(customerLedger.status === 200 && Array.isArray(customerLedger.data.entries), 'GET /customers/:id/ledger');

  // ---------- Weighments ----------
  console.log('\nWeighments');
  const weighments = await request('GET', '/weighments?page=1&limit=10', { token });
  assert(weighments.status === 200 && weighments.data.meta.total === 9, 'GET /weighments');
  const weighmentId = weighments.data.data[0].id;
  const weighment = await request('GET', `/weighments/${weighmentId}`, { token });
  assert(weighment.status === 200 && weighment.data.slipNumber.startsWith('WGM-'), 'GET /weighments/:id');

  // ---------- Commissions ----------
  console.log('\nCommissions');
  const commissions = await request('GET', '/commissions', { token });
  assert(commissions.status === 200 && commissions.data.data.length >= 6, 'GET /commissions');
  const resolved = await request('POST', '/commissions/resolve', { token, body: { productId: products.data.data.find((p) => p.name === 'Wheat').id, transactionType: 'PURCHASE' } });
  assert(resolved.status === 201 && resolved.data.rules.length >= 3, 'POST /commissions/resolve');

  // ---------- Purchases ----------
  console.log('\nPurchases');
  const purchases = await request('GET', '/purchases?page=1&limit=20', { token });
  assert(purchases.status === 200 && purchases.data.meta.total >= 13, 'GET /purchases');
  const purchaseId = purchases.data.data.find((p) => p.status === 'CONFIRMED').id;
  const purchase = await request('GET', `/purchases/${purchaseId}`, { token });
  assert(purchase.status === 200 && purchase.data.items.length >= 1, 'GET /purchases/:id');
  const drafts = await request('GET', '/purchases?status=DRAFT', { token });
  assert(drafts.status === 200 && drafts.data.data.length >= 1, 'GET /purchases?status=DRAFT');

  // ---------- Sales ----------
  console.log('\nSales');
  const sales = await request('GET', '/sales?page=1&limit=20', { token });
  assert(sales.status === 200 && sales.data.meta.total === 10, 'GET /sales');
  const saleId = sales.data.data[0].id;
  const sale = await request('GET', `/sales/${saleId}`, { token });
  assert(sale.status === 200 && !!sale.data.profit, 'GET /sales/:id includes profit');

  // ---------- Payments ----------
  console.log('\nPayments');
  const payments = await request('GET', '/payments?page=1&limit=20', { token });
  assert(payments.status === 200 && payments.data.meta.total === 18, 'GET /payments');
  const paymentId = payments.data.data[0].id;
  const payment = await request('GET', `/payments/${paymentId}`, { token });
  assert(payment.status === 200 && Array.isArray(payment.data.allocations), 'GET /payments/:id');
  const outstandingFarmer = await request('GET', `/payments/outstanding?direction=FARMER_PAYMENT&farmerId=${farmerId}`, { token });
  assert(outstandingFarmer.status === 200 && Array.isArray(outstandingFarmer.data.invoices), 'GET /payments/outstanding FARMER_PAYMENT');
  const outstandingCustomer = await request('GET', `/payments/outstanding?direction=CUSTOMER_RECEIPT&customerId=${customerId}`, { token });
  assert(outstandingCustomer.status === 200 && Array.isArray(outstandingCustomer.data.invoices), 'GET /payments/outstanding CUSTOMER_RECEIPT');

  // ---------- Inventory ----------
  console.log('\nInventory');
  const inventory = await request('GET', '/inventory', { token });
  assert(inventory.status === 200 && inventory.data.summary.totalProducts === 8, 'GET /inventory');
  assert(inventory.data.data.some((r) => Number(r.availableStock) < 0) === false, 'Inventory has no negative stock');
  const movements = await request('GET', '/inventory/movements?page=1&limit=10', { token });
  assert(movements.status === 200 && movements.data.data.length === 10, 'GET /inventory/movements');
  const register = await request('GET', '/inventory/register', { token });
  assert(register.status === 200 && register.data.data.length === 8, 'GET /inventory/register');

  // ---------- Reports & exports ----------
  console.log('\nReports & exports');
  const overview = await request('GET', '/reports/overview', { token });
  assert(overview.status === 200 && overview.data.summary.purchases.count >= 10, 'GET /reports/overview');
  const daily = await request('GET', '/reports/daily', { token });
  assert(daily.status === 200 && daily.data.purchases.length >= 3, 'GET /reports/daily');
  const monthly = await request('GET', '/reports/monthly', { token });
  assert(monthly.status === 200 && Array.isArray(monthly.data.farmerWise), 'GET /reports/monthly');
  const custom = await request('GET', '/reports/custom', { token });
  assert(custom.status === 200 && custom.data.summary.purchases.count >= 10, 'GET /reports/custom');
  const expenses = await request('GET', '/reports/expenses', { token });
  assert(expenses.status === 200 && expenses.data.data.length === 5, 'GET /reports/expenses');
  for (const fmt of ['csv', 'xlsx', 'pdf']) {
    const exp = await request('GET', `/reports/export?report=daily&format=${fmt}`, { token, binary: true });
    assert(exp.status === 200 && exp.data.length > 500, `Export daily ${fmt} (${exp.data.length} bytes)`, `status ${exp.status}`);
  }
  const stockExport = await request('GET', '/reports/export?report=stock&format=xlsx', { token, binary: true });
  assert(stockExport.status === 200 && stockExport.data.length > 500, 'Export stock xlsx');

  // ---------- Documents ----------
  console.log('\nPDF documents');
  const docs = [
    ['purchase', `/documents/purchase/${purchaseId}/receipt?download=true`],
    ['sale invoice', `/documents/sale/${saleId}/invoice?download=true`],
    ['payment receipt', `/documents/payment/${paymentId}/receipt`],
    ['weighment slip', `/documents/weighment/${weighmentId}/slip?download=true`],
    ['farmer ledger', `/documents/farmer/${farmerId}/ledger`],
    ['customer ledger', `/documents/customer/${customerId}/ledger`],
  ];
  for (const [label, path] of docs) {
    const doc = await request('GET', path, { token, binary: true });
    assert(doc.status === 200 && doc.contentType.includes('pdf') && doc.data.length > 800, `PDF ${label} (${doc.data.length} bytes)`);
  }

  // ---------- Users & audit ----------
  console.log('\nUsers & audit');
  const users = await request('GET', '/users', { token });
  assert(users.status === 200 && users.data.meta.total === 5, 'GET /users');
  const roles = await request('GET', '/users/roles', { token });
  assert(roles.status === 200 && roles.data.data.length === 5, 'GET /users/roles');
  const perms = await request('GET', '/users/permissions', { token });
  assert(perms.status === 200 && perms.data.data.length >= 28, 'GET /users/permissions');
  const audit = await request('GET', '/audit-logs?page=1&limit=10', { token });
  assert(audit.status === 200 && audit.data.data.length === 10, 'GET /audit-logs');

  // ---------- Notifications ----------
  console.log('\nNotifications');
  const notifications = await request('GET', '/notifications?page=1&limit=20', { token });
  assert(notifications.status === 200 && notifications.data.data.length > 0, 'GET /notifications');
  assert(notifications.data.unreadCount > 0, 'Unread notifications present');
  const unread = await request('GET', '/notifications/unread-count', { token });
  assert(unread.status === 200 && unread.data.unreadCount === notifications.data.unreadCount, 'GET /notifications/unread-count');
  const refreshed = await request('POST', '/notifications/refresh', { token });
  assert(refreshed.status === 200 && typeof refreshed.data.created === 'number', 'POST /notifications/refresh');

  // ---------- Settings ----------
  console.log('\nSettings');
  const settings = await request('GET', '/settings', { token });
  assert(settings.status === 200 && settings.data.business.name === 'Shri Krishna Krishi Mandi', 'GET /settings');
  const settingsPatch = await request('PATCH', '/settings', { token, body: { footerNote: 'Thank you for doing business with us.' } });
  assert(settingsPatch.status === 200 && settingsPatch.data.settings.footerNote.includes('Thank you'), 'PATCH /settings');

  // ---------- Businesses (Super Admin) ----------
  console.log('\nBusinesses (Super Admin)');
  const businesses = await request('GET', '/businesses', { token: superToken });
  assert(businesses.status === 200 && businesses.data.meta.total >= 1, 'GET /businesses');
  const businessId = businesses.data.data[0].id;
  const business = await request('GET', `/businesses/${businessId}`, { token: superToken });
  assert(business.status === 200 && business.data.users.length === 5, 'GET /businesses/:id');
  const businessOptions = await request('GET', '/businesses/options', { token: superToken });
  assert(businessOptions.status === 200 && businessOptions.data.data.length >= 1, 'GET /businesses/options');
  const forbiddenBusiness = await request('GET', '/businesses', { token });
  assert(forbiddenBusiness.status === 403, 'Merchant blocked from /businesses');

  // ---------- Write flow ----------
  console.log('\nWrite workflow (draft -> confirm -> cancel, stock guard)');
  const wheat = products.data.data.find((p) => p.name === 'Wheat');
  const draftRes = await request('POST', '/purchases', {
    token,
    body: {
      farmerId,
      transactionDate: new Date().toISOString().slice(0, 10),
      saveAsDraft: true,
      notes: 'Smoke test draft',
      items: [{ productId: wheat.id, quantityQuintal: 2, ratePerQuintal: 2400, bagCount: 3 }],
      deductions: [
        { type: 'COMMISSION', calculationType: 'PERCENTAGE', value: 2, label: 'Commission' },
        { type: 'MANDI_FEE', calculationType: 'PERCENTAGE', value: 1, label: 'Mandi Fee' },
      ],
    },
  });
  assert(draftRes.status === 201 && draftRes.data.status === 'DRAFT', 'POST /purchases (draft)', JSON.stringify(draftRes.data)?.slice(0, 200));
  const draftId = draftRes.data.id;
  const confirmRes = await request('POST', `/purchases/${draftId}/confirm`, { token });
  assert(confirmRes.status === 200 || confirmRes.status === 201, 'POST /purchases/:id/confirm', `status ${confirmRes.status}`);
  const confirmed = confirmRes.status < 300 ? await request('GET', `/purchases/${draftId}`, { token }) : null;
  assert(!!confirmed && confirmed.data.status === 'CONFIRMED', 'Draft purchase becomes CONFIRMED');
  const cancelRes = await request('POST', `/purchases/${draftId}/cancel`, { token, body: { reason: 'Smoke test cleanup' } });
  assert(cancelRes.status === 200 || cancelRes.status === 201, 'POST /purchases/:id/cancel', `status ${cancelRes.status}`);

  const overSell = await request('POST', '/sales', {
    token,
    body: {
      customerId,
      saleDate: new Date().toISOString().slice(0, 10),
      items: [{ productId: wheat.id, quantityQuintal: 9999, ratePerQuintal: 2600 }],
    },
  });
  assert(overSell.status === 400, 'Sale exceeding available stock rejected', `status ${overSell.status}`);

  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
