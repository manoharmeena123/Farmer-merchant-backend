# MASTER DEVELOPMENT PROMPT
# MANDI ERP – MULTI-TENANT AGRICULTURAL TRADING MANAGEMENT SAAS

## 1. PROJECT INTRODUCTION

Build a complete, production-ready, multi-tenant SaaS web application called "Mandi ERP".

Mandi ERP is an agricultural trading and accounting management platform designed for Indian mandi merchants, commission agents (Arhatiya), and agricultural trading businesses.

The system will digitize daily mandi operations, allowing merchants to manage farmers, agricultural products, purchases, sales, weighments, commissions, payments, outstanding balances, stock, expenses, and financial reports.

This is not just an admin dashboard or UI prototype. It must be a fully functional business management application connected to a real database and backend APIs.

### Final product decisions

- Application type: Web-based Admin ERP.
- Business model: Multi-tenant SaaS.
- Primary users: Merchants and their employees.
- Languages: Hindi and English.
- Target market: Indian agricultural mandis.
- Currency: Indian Rupee (INR ₹).
- Primary weight units: Kilogram and Quintal.
- Frontend: React + TypeScript + Vite.
- Backend: NestJS + TypeScript.
- Database: PostgreSQL + Prisma.

The architecture must support multiple independent merchants using the same application without sharing business data.

## 2. MULTI-TENANT SAAS ARCHITECTURE

This is the most important architectural requirement.

Multiple merchants must be able to register and operate independently on the same SaaS platform.

Example:

Merchant A:
- Own farmers.
- Own employees.
- Own products.
- Own purchases.
- Own sales.
- Own payment records.
- Own inventory.
- Own reports.

Merchant B:
- Completely separate business data.
- Different farmers.
- Different employees.
- Different transactions.
- Different financial records.

Merchant A must never be able to access Merchant B's data.

### Platform-level administration

Create a Super Admin Panel for the SaaS owner.

Super Admin capabilities:

- View all registered merchants.
- Register and manage merchants.
- Activate or deactivate merchants.
- Suspend and reactivate merchant accounts.
- View merchant registration information.
- Manage subscription plans.
- Manage subscription status.
- Configure application-wide settings.
- View platform-level analytics.
- Monitor merchant usage.
- View platform audit logs.
- Manage platform announcements.
- View support requests.

Super Admin should not automatically have unrestricted access to merchant financial information. Any exceptional support access must be explicitly authorized and audited.

### Merchant-level administration

Every merchant gets an independent business dashboard.

Merchant capabilities:

- Manage their business profile.
- Add and manage employees.
- Configure employee roles and permissions.
- Register farmers.
- Manage customers and traders.
- Manage products.
- Create purchase transactions.
- Create sales transactions.
- Manage farmer payments.
- Manage customer collections.
- Manage inventory.
- View business reports.
- Configure commission and charges.
- Manage their business settings.

### Tenant identification

Every business record must be associated with a business_id / tenant_id.

Resolve tenant identity from the authenticated user's authorized business membership, never trust a client-provided tenant ID as authorization.

Enforce tenant isolation in every backend service, database query, update, delete, export, and background job.

Use PostgreSQL Row Level Security as an additional security layer where practical.

Never rely only on hiding frontend menu items for authorization.

## 3. AUTHENTICATION AND AUTHORIZATION

Implement secure authentication.

Features:
- Merchant registration.
- Login.
- Logout.
- Forgot password.
- Password reset.
- Change password.
- Refresh token rotation.
- Session management.
- Account activation.
- Account suspension.

### User roles

1. SUPER_ADMIN
2. MERCHANT_OWNER
3. MANAGER
4. ACCOUNTANT
5. WEIGHMENT_OPERATOR
6. STAFF

### Permission system

Implement configurable role-based permissions.

Example permissions:

- farmers.view
- farmers.create
- farmers.update
- farmers.delete
- purchases.view
- purchases.create
- purchases.update
- purchases.cancel
- sales.view
- sales.create
- sales.update
- payments.view
- payments.create
- payments.cancel
- inventory.view
- inventory.adjust
- reports.view
- employees.manage
- settings.manage

Allow merchant owners to assign permissions to employees.

Support separate permissions for viewing, creating, updating, cancelling, approving, exporting, and printing.

The merchant owner should retain full control over their own business.

## 4. APPLICATION LAYOUT

Build a premium, modern, professional ERP interface.

### Sidebar navigation

Dashboard

BUSINESS MANAGEMENT
- Farmers
- Customers / Traders
- Products
- Purchase Management
- Sales Management
- Weighment
- Inventory / Stock

FINANCIAL MANAGEMENT
- Farmer Payments
- Customer Collections
- Farmer Ledger
- Customer Ledger
- Expenses
- Cash Book
- Commission & Charges

REPORTS
- Daily Reports
- Purchase Reports
- Sales Reports
- Payment Reports
- Stock Reports
- Profit & Loss

ADMINISTRATION
- Employees & Roles
- Notifications
- Business Settings
- My Profile

### UI requirements

- Responsive layout.
- Collapsible sidebar.
- Modern top navigation.
- Global search.
- Notification center.
- Profile dropdown.
- Hindi/English language selector.
- Breadcrumb navigation.
- Data tables with server-side pagination.
- Advanced filters.
- Sorting.
- Search.
- Export options.
- Loading skeletons.
- Empty states.
- Confirmation dialogs.
- Toast notifications.
- Consistent form layouts.
- Reusable modal and drawer components.

Use Shadcn UI, Tailwind CSS, and Lucide icons.

Use a clean agricultural green design system.

Primary green: #2E7D32.
Dark green: #1B4332.
Background: #F8FAF7.
Cards: #FFFFFF.
Accent: #E9B949.

Avoid excessive gradients, unnecessary animations, and overly decorative dashboards.

## 5. DASHBOARD

Create a real-time merchant business dashboard.

### Summary cards

- Total Farmers.
- Total Customers.
- Total Purchases Today.
- Total Sales Today.
- Total Purchase Quantity.
- Total Sales Quantity.
- Total Purchase Amount.
- Total Sales Amount.
- Farmer Outstanding.
- Customer Outstanding.
- Available Stock.
- Today's Expenses.

### Charts

- Daily Purchase vs Sales.
- Monthly Purchase vs Sales.
- Product-wise Purchase.
- Product-wise Sales.
- Payment Collection Trends.
- Farmer Outstanding Trends.
- Monthly Business Performance.

### Dashboard filters

- Today.
- Yesterday.
- Last 7 Days.
- Last 30 Days.
- This Month.
- Last Month.
- Custom Date Range.

### Recent activity

Show recent:
- Farmer registrations.
- Purchase transactions.
- Sales transactions.
- Farmer payments.
- Customer collections.
- Stock adjustments.
- Transaction cancellations.

Every dashboard statistic must come from actual database records.

## 6. FARMER MANAGEMENT

Create complete farmer CRUD operations.

### Farmer registration fields

- Farmer ID (auto-generated).
- Farmer Name.
- Father's Name.
- Mobile Number.
- Alternate Mobile Number.
- Village.
- Post Office.
- Tehsil.
- District.
- State.
- PIN Code.
- Full Address.
- Aadhaar Number (optional, masked and securely stored).
- Bank Name (optional).
- Bank Account Number (optional).
- IFSC Code (optional).
- Farmer Photo.
- Notes.
- Registration Date.
- Status.

### Farmer listing

Display:
- Farmer ID.
- Farmer Name.
- Mobile Number.
- Village.
- Total Transactions.
- Total Quantity Sold.
- Total Gross Amount.
- Total Net Payable.
- Total Paid.
- Remaining Balance.
- Last Transaction.
- Status.

### Farmer profile

Create dedicated farmer detail pages containing:

1. Personal Information.
2. Contact Details.
3. Financial Summary.
4. Purchase History.
5. Payment History.
6. Farmer Ledger.
7. Outstanding Balance.
8. Advance Payments.
9. Downloadable Statement.

Provide a date-filtered farmer passbook/ledger.

Search farmers by:
- Farmer ID.
- Name.
- Mobile Number.
- Village.

Prevent duplicate farmers within the same merchant where applicable. Allow an authorized user to override duplicate warnings.

A farmer may have separate accounts with different merchants. Farmer records must not be globally shared between tenants.

## 7. PRODUCT MANAGEMENT

Manage agricultural products.

Fields:
- Product ID.
- Product Name.
- Hindi Name.
- English Name.
- Product Category.
- Product Variety.
- Unit.
- Default Rate (optional).
- Default Commission Rule.
- Description.
- Status.

Seed common Indian agricultural products:

- Wheat (गेहूं).
- Soybean (सोयाबीन).
- Gram (चना).
- Mustard (सरसों).
- Maize (मक्का).
- Garlic (लहसुन).
- Onion (प्याज).
- Lentils.
- Paddy (धान).
- Other crops.

Allow merchants to create their own products and varieties.

Support KG, Quintal, Ton, and Bag.

Conversion:
1 Quintal = 100 KG.
1 Metric Ton = 1000 KG.

For Bag, use a configurable weight instead of assuming a universal conversion.

## 8. PURCHASE MANAGEMENT

This is the core module of the application.

Create a fast purchase-entry workflow.

A merchant should be able to register everything when a farmer brings agricultural products to the mandi.

### Purchase header

- Purchase ID.
- Purchase Number.
- Transaction Date.
- Transaction Time.
- Farmer.
- Vehicle Number.
- Gate Pass Number.
- Lot Number.
- Notes.
- Created By.

### Purchase item details

Allow multiple products in one purchase.

Each item should contain:

- Product.
- Variety.
- Grade.
- Quantity.
- Unit.
- Rate per Quintal.
- Gross Amount.
- Deductions.
- Net Amount.

### Weighment details

Allow multiple weighments per purchase item.

Fields:
- Gross Weight.
- Tare Weight.
- Net Weight.
- Bag Count.
- Weighment Slip Number.
- Weighment Time.
- Operator.

Net Weight = Gross Weight - Tare Weight.

Convert quantity into quintals for pricing.

Quantity in Quintals = Net Weight in KG / 100.

### Pricing

Gross Amount = Quantity in Quintals × Rate per Quintal.

Use decimal arithmetic.

### Deductions

Support configurable deductions:

- Commission.
- Mandi Fee.
- Labour / Hamali.
- Weighment Charges.
- Transportation.
- Cleaning.
- Other Charges.

Deductions may be:
- Percentage-based.
- Fixed amount.
- Per-quintal based.
- Per-bag based.

Configure the calculation base and applicability for each charge.

Do not hardcode statutory mandi fee or commission rates. Allow the merchant to configure applicable rules.

### Final settlement

Gross Amount = Total Purchase Item Amount.

Total Deductions = Sum of applicable deductions.

Net Payable = Gross Amount - Total Deductions.

Amount Paid = Sum of payments allocated to the purchase.

Outstanding = Net Payable - Amount Paid.

### Purchase workflow

DRAFT → CONFIRMED → PARTIALLY_PAID / PAID → CLOSED.

Allow cancellation and reversal with proper authorization.

Generate:
- Purchase Receipt.
- Farmer Payment Statement.
- Weighment Slip.

Provide PDF download, print, and WhatsApp sharing.

## 9. SALES MANAGEMENT

Record all agricultural products sold by the merchant.

### Sales header

- Sales ID.
- Invoice Number.
- Date.
- Customer / Trader.
- Payment Terms.
- Vehicle Number.
- Notes.

### Sales items

- Product.
- Variety.
- Quantity.
- Unit.
- Rate per Quintal.
- Gross Amount.
- Discounts.
- Charges.
- Net Amount.

### Sales settlement

- Total Sales Amount.
- Amount Received.
- Outstanding Amount.
- Payment Mode.
- Payment Status.

Allow multiple products per invoice.

Support partial and advance collections.

Prevent selling more than available stock when inventory tracking is enabled.

Support stock-free trading workflows for merchants who buy and sell directly without maintaining physical stock.

Generate professional sales invoices.

## 10. FARMER PAYMENTS

Build a complete farmer payment management system.

Features:
- Full payment.
- Partial payment.
- Advance payment.
- Multiple payments against one purchase.
- Payment against multiple purchases.
- Unallocated advance balance.
- Payment reversal.
- Payment receipts.

Payment modes:
- Cash.
- UPI.
- Bank Transfer.
- NEFT.
- RTGS.
- Cheque.
- Other.

Fields:
- Payment ID.
- Farmer.
- Payment Date.
- Amount.
- Payment Mode.
- Reference Number.
- Bank Details (if applicable).
- Allocated Purchases.
- Notes.
- Recorded By.

Display:
- Total Amount Due.
- Total Amount Paid.
- Advance Balance.
- Remaining Balance.

## 11. CUSTOMER COLLECTIONS

Manage all money received from customers and traders.

Features:
- Full payment.
- Partial payment.
- Advance received.
- Payment allocation to sales invoices.
- Customer outstanding.
- Payment history.
- Customer ledger.
- Collection receipt.

Allow a single payment to be allocated across multiple sales invoices.

## 12. LEDGER AND ACCOUNTING

Create individual ledgers for every farmer and customer.

### Farmer ledger

Show:
- Opening Balance.
- Purchase Credits.
- Deductions.
- Payments.
- Advances.
- Adjustments.
- Closing Balance.

### Customer ledger

Show:
- Opening Balance.
- Sales Debits.
- Payments Received.
- Credit Notes.
- Adjustments.
- Closing Balance.

Use a consistent accounting sign convention and explain balances clearly in the UI.

Implement immutable financial ledger entries. Do not silently overwrite historical financial records.

Use reversal entries for cancelled or corrected financial transactions.

### Cash book

Record:
- Cash In.
- Cash Out.
- Opening Cash.
- Closing Cash.
- Daily Collections.
- Daily Payments.
- Other Expenses.

Keep payment and cash movements traceable to their source transactions.

## 13. INVENTORY MANAGEMENT

Build an optional stock management module.

Stock calculations:

Available Stock = Opening Stock + Purchases + Stock Inflows - Sales - Stock Outflows.

Features:
- Product-wise Stock.
- Lot-wise Stock.
- Purchase Inward.
- Sales Outward.
- Returns.
- Stock Adjustments.
- Stock Transfer (future-ready).
- Low Stock Alerts.
- Stock Valuation.

Maintain a stock movement record for every inventory-changing operation.

Do not treat a financial purchase as automatically adding physical stock unless the merchant has enabled the appropriate stock workflow.

## 14. EXPENSE MANAGEMENT

Create an expense module.

Expense categories:
- Labour.
- Transportation.
- Rent.
- Electricity.
- Packaging.
- Office Expenses.
- Maintenance.
- Other.

Fields:
- Expense ID.
- Category.
- Date.
- Amount.
- Payment Mode.
- Description.
- Attachment.
- Recorded By.

Include expense summaries in profit and loss reports.

Prevent double-counting expenses already deducted in purchase transactions.

## 15. REPORTS AND ANALYTICS

Create comprehensive reports.

Daily:
- Daily Purchase Register.
- Daily Sales Register.
- Daily Farmer Payments.
- Daily Customer Collections.
- Daily Cash Book.
- Daily Expenses.
- Daily Stock Report.

Farmer:
- Farmer-wise Purchases.
- Farmer Ledger.
- Farmer Outstanding.
- Farmer Payment Report.

Product:
- Product-wise Purchase.
- Product-wise Sales.
- Product-wise Quantity.
- Average Purchase Rate.
- Average Sales Rate.
- Stock Report.

Financial:
- Purchase Summary.
- Sales Summary.
- Outstanding Report.
- Collections Report.
- Payments Report.
- Expense Report.
- Profit & Loss.

Filters:
- Date Range.
- Farmer.
- Customer.
- Product.
- Employee.
- Payment Status.
- Payment Mode.

Export PDF, Excel, and CSV.

## 16. COMMISSION AND CHARGES

Provide configurable rules per merchant.

Each rule should support:
- Name.
- Applicable Transaction Type.
- Product.
- Calculation Type.
- Percentage / Fixed Value.
- Calculation Base.
- Effective From.
- Effective To.
- Active Status.

Allow merchants to configure their own applicable charges.

Historical transactions must retain the charge values and calculation rules applied at the time of confirmation.

## 17. EMPLOYEE MANAGEMENT

Merchant can create and manage employees.

Fields:
- Employee ID.
- Name.
- Mobile Number.
- Email.
- Username.
- Password Invitation / Reset.
- Role.
- Custom Permissions.
- Joining Date.
- Status.

Features:
- Add Employee.
- Edit Employee.
- Deactivate Employee.
- Assign Roles.
- Manage Permissions.
- View Activity History.
- Last Login.

An employee can only access the business they are assigned to.

## 18. NOTIFICATIONS

In-app notifications for:
- Pending farmer payments.
- Pending customer collections.
- Purchase completed.
- Sales completed.
- Stock alerts.
- New employee.
- Transaction cancellation.
- Important business events.

Keep WhatsApp and SMS as optional integrations.

## 19. BUSINESS SETTINGS

Each merchant should manage their own:

- Business Name.
- Business Logo.
- Owner Name.
- Mandi Name.
- Address.
- Mobile Number.
- GST Details (optional).
- Financial Year.
- Invoice Prefix.
- Receipt Prefix.
- Default Language.
- Default Weight Unit.
- Commission Rules.
- Charge Rules.
- Print Configuration.
- Number Formatting.

Support Hindi and English across all navigation, forms, validation messages, tables, reports, receipts, and printable documents.

Use translation keys rather than hardcoded translated text.

## 20. DATABASE ARCHITECTURE

Use PostgreSQL and Prisma.

Create normalized relational tables with foreign keys, indexes, unique constraints, and proper delete restrictions.

All tenant-owned records must contain business_id.

Use decimal types for monetary and weight calculations.

Suggested database entities:

PLATFORM:
- users
- businesses
- business_memberships
- roles
- permissions
- role_permissions
- user_permissions
- subscription_plans
- subscriptions
- audit_logs

BUSINESS:
- business_settings
- farmers
- farmer_documents
- customers
- products
- product_categories
- product_varieties
- units
- employees (or business memberships with employee profiles)

PURCHASE:
- purchases
- purchase_items
- weighment_records
- purchase_deductions
- commission_rules

SALES:
- sales
- sales_items
- sales_charges

FINANCE:
- payments
- payment_allocations
- ledger_accounts
- ledger_entries
- expenses
- expense_categories
- cash_transactions

INVENTORY:
- inventory_balances
- inventory_movements
- stock_adjustments
- stock_lots

SYSTEM:
- notifications
- document_sequences
- file_attachments
- system_settings

Implement additional supporting tables where necessary.

## 21. CRITICAL DATABASE AND FINANCIAL RULES

- Use Decimal/NUMERIC for financial and weight calculations.
- Never use JavaScript floating-point arithmetic for money.
- Use database transactions for financial operations.
- Use unique transaction numbers per business.
- Use tenant-scoped uniqueness constraints.
- Maintain historical transaction snapshots.
- Never permanently delete confirmed financial transactions.
- Use reversals and adjustment entries.
- Store created_by and updated_by.
- Store timestamps consistently in UTC.
- Display dates in the merchant's configured timezone.
- Maintain an audit log.
- Prevent duplicate payment allocations.
- Prevent over-allocation of payments.
- Prevent negative balances unless explicitly supported by the relevant business rule.
- Recalculate balances from authoritative ledger entries.
- Keep inventory and accounting records consistent.

Implement idempotency for payment and transaction confirmation APIs.

## 22. SAAS SUBSCRIPTION MANAGEMENT

Prepare the SaaS platform for paid subscriptions.

Subscription plan fields:
- Plan Name.
- Monthly Price.
- Yearly Price.
- Maximum Employees.
- Maximum Farmers.
- Storage Limit.
- Feature Access.
- Trial Duration.
- Active Status.

Subscription statuses:
- TRIAL.
- ACTIVE.
- PAST_DUE.
- SUSPENDED.
- CANCELLED.
- EXPIRED.

Build plan management and subscription status management in the Super Admin Panel.

Keep payment gateway integration modular. Do not make the initial business workflows dependent on a subscription payment provider.

## 23. SECURITY REQUIREMENTS

Implement:
- Secure password hashing.
- JWT access tokens.
- Refresh token rotation.
- Rate limiting.
- Request validation.
- Tenant isolation.
- Role-based authorization.
- Audit logging.
- Secure file upload validation.
- Sensitive data masking.
- HTTPS deployment.
- Secure cookies where applicable.
- SQL injection protection.
- CORS configuration.
- Backup and recovery strategy.

Never expose Aadhaar, bank account details, or other sensitive data unnecessarily.

## 24. API DESIGN

Use REST API architecture.

API prefixes:
- /api/v1/auth
- /api/v1/platform
- /api/v1/businesses
- /api/v1/farmers
- /api/v1/customers
- /api/v1/products
- /api/v1/purchases
- /api/v1/sales
- /api/v1/weighments
- /api/v1/payments
- /api/v1/ledgers
- /api/v1/inventory
- /api/v1/expenses
- /api/v1/reports
- /api/v1/employees
- /api/v1/notifications
- /api/v1/settings

Provide:
- Standard response structures.
- Consistent error handling.
- Validation errors.
- Pagination metadata.
- Filtering and sorting.
- Swagger API documentation.

Use backend services for business calculations. Never rely on frontend calculations as the source of financial truth.

## 25. PRINTING AND DOCUMENTS

Generate professional printable documents:

1. Farmer Purchase Receipt.
2. Weighment Slip.
3. Farmer Payment Receipt.
4. Farmer Ledger Statement.
5. Sales Invoice.
6. Customer Payment Receipt.
7. Customer Ledger.
8. Daily Purchase Register.
9. Daily Sales Register.
10. Cash Book.

Support Hindi and English printing.

Documents should contain:
- Merchant logo.
- Merchant name.
- Address.
- Contact number.
- Transaction number.
- Date.
- Product information.
- Quantity.
- Rate.
- Gross amount.
- Deductions.
- Net amount.
- Payment details.
- Remaining balance.

## 26. DEVELOPMENT AND QUALITY REQUIREMENTS

Build the application module by module.

For every module:
- Create database models.
- Create Prisma migrations.
- Create backend DTOs.
- Create services.
- Create controllers.
- Implement authorization.
- Create frontend pages.
- Connect frontend to APIs.
- Implement forms and validation.
- Implement tables and filters.
- Add loading and empty states.
- Test CRUD operations.
- Test tenant isolation.
- Test business calculations.

Write unit tests and integration tests.

Test important workflows:

1. Merchant registration.
2. Employee creation.
3. Farmer registration.
4. Purchase creation.
5. Weighment calculation.
6. Deduction calculation.
7. Partial farmer payment.
8. Farmer ledger update.
9. Sales creation.
10. Customer collection.
11. Inventory update.
12. Purchase cancellation and reversal.
13. Tenant data isolation.
14. Permission enforcement.

## 27. DEVELOPMENT DELIVERABLES

Provide:

- Complete frontend source code.
- Complete backend source code.
- PostgreSQL database schema.
- Prisma schema.
- Database migrations.
- Seed scripts.
- API documentation.
- Environment variable examples.
- Docker configuration.
- Development setup instructions.
- Production deployment instructions.
- README.md.
- Automated tests.

## 28. IMPLEMENTATION STRATEGY

Do not generate the entire application as one unstructured code dump.

Follow these stages:

PHASE 1: Architecture and project setup.
PHASE 2: Authentication and multi-tenant infrastructure.
PHASE 3: Merchant dashboard and employee management.
PHASE 4: Farmer, customer and product management.
PHASE 5: Purchase and weighment management.
PHASE 6: Farmer payments and ledger.
PHASE 7: Sales and customer collections.
PHASE 8: Inventory and expenses.
PHASE 9: Reports and analytics.
PHASE 10: SaaS administration and subscription management.
PHASE 11: Testing, security and production deployment.

Complete each phase before moving to the next.

Maintain a DEVELOPMENT_PROGRESS.md file with:
- Completed features.
- Pending features.
- Database migrations.
- API implementation status.
- UI implementation status.
- Known bugs.
- Next development tasks.

Never replace completed functionality with placeholder implementations.

## 29. FINAL ACCEPTANCE CRITERIA

The project is considered complete only when:

- Multiple merchants can register and operate independently.
- Tenant data is fully isolated.
- Merchants can manage their employees.
- Merchants can register farmers and customers.
- Merchants can record multiple agricultural products in one purchase.
- Weighment and amount calculations work correctly.
- Partial and advance payments work correctly.
- Farmer and customer ledgers are accurate.
- Merchants can sell products and track collections.
- Inventory updates correctly when enabled.
- All major reports work with real data.
- Hindi and English are supported.
- Receipts and invoices can be printed and downloaded.
- Backend authorization is enforced.
- Automated tests cover critical workflows.
- The application can be deployed to production.

Build Mandi ERP as a reliable, scalable, secure agricultural trading ERP for real Indian mandi businesses.