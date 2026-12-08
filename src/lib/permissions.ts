/** Every permission the app checks. Roles are sets of these and are editable by admins. */
export const PERMISSIONS = {
  "users.manage": "Create and edit users, reset passwords",
  "roles.manage": "Create and edit roles and their permissions",
  "settings.manage": "Change validation, security, storage and OCR settings",
  "reference.manage": "Edit suppliers, sites, accounts, mappings, prices, fuel categories, profiles and templates",
  "imports.upload": "Upload transaction exports",
  "invoices.upload": "Upload invoice PDFs and enter invoices manually",
  "invoices.review": "Confirm, reject or supersede invoices",
  "reports.view": "View imports, invoices and the comparison",
  "reports.export": "Download the comparison and reports (Excel)",
  "audit.view": "View the audit log",
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const SEED_ROLES: { name: string; description: string; permissions: Permission[] }[] = [
  { name: "Admin", description: "Full access", permissions: ALL_PERMISSIONS },
  {
    name: "Approver",
    description: "Maintains reference data; uploads and reviews",
    permissions: ["reference.manage", "imports.upload", "invoices.upload", "invoices.review", "reports.view", "reports.export", "audit.view"],
  },
  {
    name: "Validator",
    description: "Uploads data and reviews invoices",
    permissions: ["imports.upload", "invoices.upload", "invoices.review", "reports.view", "reports.export"],
  },
  { name: "Viewer", description: "Read-only access to results", permissions: ["reports.view"] },
];
