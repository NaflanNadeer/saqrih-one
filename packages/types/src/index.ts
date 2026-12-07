/** Organisation kinds. Kind decides which modules an org can enable. */
export const ORG_KINDS = ["company", "agency", "platform", "personal"] as const;
export type OrgKind = (typeof ORG_KINDS)[number];

/**
 * Permission keys checked on the server. Roles grant sets of these.
 * Adding a key is a code change reviewed with the permission matrix (plan §Multi-tenant access model).
 */
export const PERMISSIONS = [
  "org.read",
  "member.read",
  "member.invite",
  "audit.read",
  // M2: workforce records
  "employee.read",
  "employee.write",
  "employee.import",
  "employee.export",
  "structure.manage",
  // M3: documents. Numbers and files are separate, narrower permissions (C4 data).
  "document.read",
  "document.write",
  "document.number.read",
  "document.file.read",
  // M4: delegation (company side), clients (agency side), renewal cases
  "delegation.manage",
  "client.read",
  "case.read",
  "case.write",
  "case.approve",
  // M5: reports and required documents, break-glass approval (company), platform administration
  "report.read",
  "compliance.manage",
  "support.approve",
  "platform.org.verify",
  "support.request",
  // M8: employee self-service. Only the employee_self role has these; its member sees their own record only
  // (database RESTRICTIVE policies, migration 0010).
  "self.read",
  "self.renewal.submit",
  // M11: salaries and the WPS file. Whoever enters a payroll cannot approve it.
  "payroll.read",
  "payroll.write",
  "payroll.approve",
  // M12: leave. The type of leave can reveal health information, so HR only.
  "leave.manage",
  "self.leave.request",
  "request.manage",
  "self.request",
  "announcement.manage",
  "attendance.manage",
  "self.attendance",
  "billing.manage",
  "platform.billing",
  // M16.2: a personal space's own data: a copy, and deleting it for good.
  "personal.manage",
  // M17.2: the organisation's referral link and what it brought in.
  "referral.read",
  // M17.3: an agency's name, colour and logo for its clients (white-label).
  "brand.manage",
  // M17.4: Saqrih staff write and publish help, guides and product updates.
  "content.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const MEMBERSHIP_STATUSES = ["active", "invited", "suspended"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

const EMPLOYEE_ADMIN = ["employee.read", "employee.write", "employee.import", "employee.export", "structure.manage"] as const;
const DOCUMENT_ADMIN = ["document.read", "document.write", "document.number.read", "document.file.read"] as const;
const CASE_FULL = ["case.read", "case.write", "case.approve"] as const;

/** Roles that always need two-step verification (the same list as app_sign_in, migration 0013). */
export const MFA_ROLES: readonly string[] = ["company_admin", "agency_owner", "platform_admin"];

/**
 * Built-in role keys seeded with org_id NULL; orgs may add custom roles later (narrower only).
 * Follows the plan's MVP permission matrix. Agency roles get no employee access here: agency access to
 * client employees goes through delegations, enforced from M4.
 */
export const BUILT_IN_ROLES = {
  // Only the customer's admin can let Saqrih support in (break-glass approval).
  company_admin: [
    "org.read", "member.read", "member.invite", "audit.read", ...EMPLOYEE_ADMIN, ...DOCUMENT_ADMIN, "delegation.manage", ...CASE_FULL,
    "report.read", "compliance.manage", "support.approve", "payroll.read", "payroll.write", "payroll.approve", "leave.manage", "request.manage", "announcement.manage", "attendance.manage", "billing.manage", "referral.read",
  ],
  hr_manager: ["org.read", "member.read", ...EMPLOYEE_ADMIN, ...DOCUMENT_ADMIN, ...CASE_FULL, "report.read", "compliance.manage", "payroll.read", "payroll.write", "leave.manage", "request.manage", "announcement.manage", "attendance.manage"],
  // Plan matrix: PRO officers edit employee documents and view images; finance and auditors see
  // expiry information but never document numbers or images.
  pro_officer: ["org.read", "member.read", "employee.read", ...DOCUMENT_ADMIN, "case.read", "case.write", "report.read"],
  // Plan matrix: finance approves quotes; auditors read cases; all of them export reports.
  finance: ["org.read", "employee.read", "employee.export", "document.read", "case.read", "case.approve", "report.read", "payroll.read", "payroll.approve"],
  auditor: ["org.read", "member.read", "audit.read", "employee.read", "employee.export", "document.read", "case.read", "report.read"],
  // Agency roles reach client data only through an active delegation, and only within its scopes.
  agency_owner: ["org.read", "member.read", "member.invite", "audit.read", "client.read", "case.read", "case.write", "billing.manage", "referral.read", "brand.manage"],
  agency_officer: ["org.read", "client.read", "case.read", "case.write"],
  // Saqrih platform staff. No customer data except through an approved, expiring, read-only break-glass grant.
  platform_admin: ["org.read", "member.read", "member.invite", "audit.read", "platform.org.verify", "support.request", "platform.billing", "content.manage"],
  platform_support: ["org.read", "support.request", "content.manage"],
  // A worker using self-service: their own employee record and documents, and reporting renewals. Granted by
  // HR per employee (POST /orgs/:orgId/employees/:id/self-service), never through the general member invite.
  // org.read: the organisation's name and their own notifications; no employee or document data.
  employee_self: ["org.read", "self.read", "self.renewal.submit", "self.leave.request", "self.request", "self.attendance"],
  // M16.1: the one member of a personal space: their own and their family's records and documents. Nothing else.
  personal_owner: ["org.read", "employee.read", "employee.write", ...DOCUMENT_ADMIN, "personal.manage", "referral.read"],
} as const satisfies Record<string, readonly Permission[]>;

/** Which organisation kinds each built-in role may be granted in. Invites outside this are refused. */
export const ROLE_ORG_KINDS: Record<BuiltInRoleKey, readonly OrgKind[]> = {
  company_admin: ["company"],
  hr_manager: ["company"],
  pro_officer: ["company"],
  finance: ["company"],
  auditor: ["company"],
  agency_owner: ["agency"],
  agency_officer: ["agency"],
  platform_admin: ["platform"],
  platform_support: ["platform"],
  employee_self: ["company"],
  personal_owner: ["personal"],
};

export const EMPLOYEE_STATUSES = ["active", "inactive", "left"] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

/** Fields an employee import may fill. Identity-document numbers are deliberately absent (M3, encrypted). */
export const EMPLOYEE_IMPORT_FIELDS = [
  "staffNo",
  "fullName",
  "nationality",
  "jobTitle",
  "branch",
  "department",
  "joinedOn",
  "leftOn",
  "status",
  "workEmail",
  "phone",
] as const;
export type EmployeeImportField = (typeof EMPLOYEE_IMPORT_FIELDS)[number];

export const IMPORT_STATUSES = ["uploaded", "validated", "committed", "rolled_back"] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];
export type BuiltInRoleKey = keyof typeof BUILT_IN_ROLES;

/** Delegation scopes an agency can be granted by a client company. Payroll is never a default. */
export const DELEGATION_SCOPES = ["renewals", "employee.basic", "documents", "payroll"] as const;
export type DelegationScope = (typeof DELEGATION_SCOPES)[number];

/** Identity resolved from a verified token. The org is the workspace the user selected. */
export interface AuthClaims {
  userId: string;
  orgId: string | null;
}

/** Context every tenant-scoped data call requires. Never built from a request body. */
export interface TenantContext {
  userId: string;
  orgId: string;
  permissions: ReadonlySet<Permission>;
  requestId: string;
}

/** Members holding this permission receive document-expiry reminders for their organisation. */
export const REMINDER_RECIPIENT_PERMISSION: Permission = "document.write";

export const EXPIRY_STATUSES = ["expired", "due", "valid", "none"] as const;
export type ExpiryStatus = (typeof EXPIRY_STATUSES)[number];
/** A document is "due" when it expires within this many days. */
export const DUE_WINDOW_DAYS = 30;

export const ATTACHMENT_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export type AttachmentType = (typeof ATTACHMENT_TYPES)[number];
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

// ---------------------------------------------------------------------------
// M4: renewal cases
// ---------------------------------------------------------------------------
export const CASE_SERVICE_TYPES = [
  "qid_renewal",
  "passport_renewal",
  "residence_permit_renewal",
  "work_permit",
  "visa",
  "health_card_renewal",
  "cr_renewal",
  "trade_licence_renewal",
  "establishment_card_renewal",
  "other",
] as const;
export type CaseServiceType = (typeof CASE_SERVICE_TYPES)[number];

/** Internal workflow statuses. They are never presented as a government status. */
export const CASE_STATUSES = ["new", "awaiting_documents", "in_progress", "submitted", "completed", "cancelled"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

/** Allowed status transitions. completed and cancelled are terminal. */
export const CASE_TRANSITIONS: Record<CaseStatus, readonly CaseStatus[]> = {
  new: ["awaiting_documents", "in_progress", "cancelled"],
  awaiting_documents: ["in_progress", "cancelled"],
  in_progress: ["awaiting_documents", "submitted", "cancelled"],
  submitted: ["in_progress", "completed", "cancelled"],
  completed: [],
  cancelled: [],
};

// ---------------------------------------------------------------------------
// M5: break-glass support access
// ---------------------------------------------------------------------------
/** An approved support grant lasts this long and is read-only (plan: break-glass, 60-minute expiry). */
export const SUPPORT_ACCESS_MINUTES = 60;

export const LEAVE_TYPES = ["annual", "sick", "maternity", "hajj", "unpaid", "other"] as const;

/** What a worker can ask HR for. */
export const STAFF_REQUEST_TYPES = [
  "salary_certificate", "employment_certificate", "experience_letter", "contract_copy", "renewal_help", "document_correction", "reimbursement", "payroll_query", "other",
] as const;

// ---------------------------------------------------------------------------
// M15.2: features by plan. A permission whose feature the organisation does not have is refused (plan_feature).
// ---------------------------------------------------------------------------
export const FEATURES = ["self_service", "cases", "leave", "requests", "announcements", "attendance", "payroll"] as const;
export type Feature = (typeof FEATURES)[number];
export const PERMISSION_FEATURE: Partial<Record<Permission, Feature>> = {
  "self.read": "self_service",
  "self.renewal.submit": "self_service",
  "self.leave.request": "leave",
  "self.request": "requests",
  "self.attendance": "attendance",
  "case.read": "cases",
  "case.write": "cases",
  "case.approve": "cases",
  "leave.manage": "leave",
  "request.manage": "requests",
  "announcement.manage": "announcements",
  "attendance.manage": "attendance",
  "payroll.read": "payroll",
  "payroll.write": "payroll",
  "payroll.approve": "payroll",
};
