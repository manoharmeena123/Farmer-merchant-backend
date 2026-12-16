export interface PermissionDefinition {
  code: string;
  module: string;
  action: string;
  description: string;
}

export const PERMISSIONS: PermissionDefinition[] = [
  { code: 'farmers.read', module: 'farmers', action: 'read', description: 'View farmers and ledgers' },
  { code: 'farmers.write', module: 'farmers', action: 'write', description: 'Create, edit and update farmers' },
  { code: 'products.read', module: 'products', action: 'read', description: 'View products and categories' },
  { code: 'products.write', module: 'products', action: 'write', description: 'Manage products and categories' },
  { code: 'purchases.read', module: 'purchases', action: 'read', description: 'View purchase transactions' },
  { code: 'purchases.write', module: 'purchases', action: 'write', description: 'Create, edit, confirm and cancel purchases' },
  { code: 'sales.read', module: 'sales', action: 'read', description: 'View sales transactions' },
  { code: 'sales.write', module: 'sales', action: 'write', description: 'Create, edit and cancel sales' },
  { code: 'payments.read', module: 'payments', action: 'read', description: 'View payments and receipts' },
  { code: 'payments.write', module: 'payments', action: 'write', description: 'Record farmer payments and customer receipts' },
  { code: 'customers.read', module: 'customers', action: 'read', description: 'View customers and ledgers' },
  { code: 'customers.write', module: 'customers', action: 'write', description: 'Manage customers / traders' },
  { code: 'weighments.read', module: 'weighments', action: 'read', description: 'View weighment records' },
  { code: 'weighments.write', module: 'weighments', action: 'write', description: 'Create and edit weighment records' },
  { code: 'commissions.read', module: 'commissions', action: 'read', description: 'View commission and charge rules' },
  { code: 'commissions.write', module: 'commissions', action: 'write', description: 'Manage commission and charge rules' },
  { code: 'inventory.read', module: 'inventory', action: 'read', description: 'View stock and stock movements' },
  { code: 'inventory.write', module: 'inventory', action: 'write', description: 'Adjust stock and manage inventory' },
  { code: 'inventory.override', module: 'inventory', action: 'override', description: 'Allow selling more than available stock' },
  { code: 'reports.read', module: 'reports', action: 'read', description: 'View reports and analytics' },
  { code: 'users.read', module: 'users', action: 'read', description: 'View employees, roles and audit history' },
  { code: 'users.write', module: 'users', action: 'write', description: 'Manage employees and their permissions' },
  { code: 'notifications.read', module: 'notifications', action: 'read', description: 'View notifications' },
  { code: 'notifications.write', module: 'notifications', action: 'write', description: 'Mark notifications as read and refresh alerts' },
  { code: 'settings.read', module: 'settings', action: 'read', description: 'View business settings' },
  { code: 'settings.write', module: 'settings', action: 'write', description: 'Update business settings' },
  { code: 'audit.read', module: 'audit', action: 'read', description: 'View audit logs' },
  { code: 'businesses.manage', module: 'businesses', action: 'manage', description: 'Manage merchant businesses (Super Admin)' },
];

export const ALL_PERMISSION_CODES = PERMISSIONS.map((p) => p.code);

export const ROLE_DEFINITIONS = [
  { name: 'SUPER_ADMIN', label: 'Super Admin', description: 'Complete application access across businesses' },
  { name: 'MERCHANT', label: 'Merchant / Owner', description: 'Complete access to their own business' },
  { name: 'ACCOUNTANT', label: 'Accountant', description: 'Purchases, sales, payments, ledgers and reports' },
  { name: 'WEIGHMENT_OPERATOR', label: 'Weighment Operator', description: 'Weighment entries and slips' },
  { name: 'STAFF', label: 'Staff', description: 'Limited operational access' },
] as const;

const MERCHANT_PERMISSIONS = ALL_PERMISSION_CODES.filter((c) => c !== 'businesses.manage');

const ROLE_PERMISSION_MAP: Record<string, string[]> = {
  SUPER_ADMIN: ALL_PERMISSION_CODES,
  MERCHANT: MERCHANT_PERMISSIONS,
  ACCOUNTANT: [
    'farmers.read', 'farmers.write', 'products.read', 'purchases.read', 'purchases.write',
    'sales.read', 'sales.write', 'payments.read', 'payments.write', 'customers.read', 'customers.write',
    'weighments.read', 'commissions.read', 'inventory.read', 'reports.read',
    'notifications.read', 'notifications.write', 'settings.read', 'audit.read',
  ],
  WEIGHMENT_OPERATOR: [
    'farmers.read', 'products.read', 'weighments.read', 'weighments.write',
    'purchases.read', 'inventory.read', 'notifications.read', 'notifications.write',
  ],
  STAFF: [
    'farmers.read', 'farmers.write', 'products.read', 'purchases.read', 'purchases.write',
    'sales.read', 'payments.read', 'customers.read', 'weighments.read', 'inventory.read',
    'notifications.read', 'notifications.write',
  ],
};

export function permissionsForRole(roleName: string): string[] {
  return ROLE_PERMISSION_MAP[roleName] ?? [];
}
