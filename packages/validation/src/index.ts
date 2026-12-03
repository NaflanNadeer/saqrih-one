import { z } from "zod";
import {
  BUILT_IN_ROLES,
  CASE_SERVICE_TYPES,
  CASE_STATUSES,
  DELEGATION_SCOPES,
  EMPLOYEE_IMPORT_FIELDS,
  EMPLOYEE_STATUSES,
  EXPIRY_STATUSES,
  IMPORT_STATUSES,
  type EmployeeImportField,
} from "@saqrih/types";

export const uuidSchema = z.string().uuid();

const roleKeys = Object.keys(BUILT_IN_ROLES) as [string, ...string[]];

/** Body for POST /orgs/:id/members. Unknown keys are rejected so no org/user id can be smuggled in. */
export const inviteMemberSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    roleKey: z.enum(roleKeys),
  })
  .strict();
/** M9.4: exactly one change per call. */
export const updateMemberSchema = z
  .object({ roleKey: z.enum(roleKeys).optional(), status: z.enum(["active", "suspended"]).optional() })
  .strict()
  .refine((v) => (v.roleKey === undefined) !== (v.status === undefined), "send either roleKey or status");
export type InviteMemberInput = z.infer<typeof inviteMemberSchema>;

export const devTokenRequestSchema = z
  .object({ userId: uuidSchema, orgId: uuidSchema.nullable().default(null), mfa: z.boolean().default(false) })
  .strict();

// ---------------------------------------------------------------------------
// M2: branches, departments, employees
// ---------------------------------------------------------------------------

/** Field rules shared by the API and the spreadsheet import, so both paths accept exactly the same values. */
export const employeeField = {
  staffNo: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/, "letters, digits and . _ / - only, up to 40 characters"),
  fullName: z.string().trim().min(1).max(200),
  nationality: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "two-letter ISO country code, for example IN, PH, NP"),
  jobTitle: z.string().trim().min(1).max(120),
  joinedOn: z.iso.date(),
  leftOn: z.iso.date(),
  status: z.enum(EMPLOYEE_STATUSES),
  workEmail: z.string().trim().toLowerCase().email().max(254),
  phone: z
    .string()
    .transform((v) => v.replace(/[\s().-]/g, ""))
    .pipe(z.string().regex(/^\+?[0-9]{6,15}$/, "digits with an optional leading +, 6 to 15 digits")),
};

const leftAfterJoined = (v: { joinedOn?: string | null; leftOn?: string | null }) =>
  !v.joinedOn || !v.leftOn || v.leftOn >= v.joinedOn;

export const employeeCreateSchema = z
  .object({
    staffNo: employeeField.staffNo,
    fullName: employeeField.fullName,
    nationality: employeeField.nationality.nullable().optional(),
    jobTitle: employeeField.jobTitle.nullable().optional(),
    branchId: uuidSchema.nullable().optional(),
    departmentId: uuidSchema.nullable().optional(),
    joinedOn: employeeField.joinedOn.nullable().optional(),
    leftOn: employeeField.leftOn.nullable().optional(),
    status: employeeField.status.default("active"),
    workEmail: employeeField.workEmail.nullable().optional(),
    phone: employeeField.phone.nullable().optional(),
  })
  .strict()
  .refine(leftAfterJoined, { path: ["leftOn"], message: "leftOn is before joinedOn" });
export type EmployeeCreateInput = z.infer<typeof employeeCreateSchema>;

/** PATCH: any subset of fields plus the version read by the client (optimistic concurrency). */
export const employeePatchSchema = z
  .object({
    version: z.number().int().positive(),
    staffNo: employeeField.staffNo.optional(),
    fullName: employeeField.fullName.optional(),
    nationality: employeeField.nationality.nullable().optional(),
    jobTitle: employeeField.jobTitle.nullable().optional(),
    branchId: uuidSchema.nullable().optional(),
    departmentId: uuidSchema.nullable().optional(),
    joinedOn: employeeField.joinedOn.nullable().optional(),
    leftOn: employeeField.leftOn.nullable().optional(),
    status: employeeField.status.optional(),
    workEmail: employeeField.workEmail.nullable().optional(),
    phone: employeeField.phone.nullable().optional(),
  })
  .strict();
export type EmployeePatchInput = z.infer<typeof employeePatchSchema>;

export const employeeListQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(100).optional(),
    status: z.enum(EMPLOYEE_STATUSES).optional(),
    branchId: uuidSchema.optional(),
    departmentId: uuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    /** Opaque cursor from the previous page's `next`. */
    after: z.string().max(200).optional(),
  })
  .strict();
export type EmployeeListQuery = z.infer<typeof employeeListQuerySchema>;

export const unitCreateSchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();

// ---------------------------------------------------------------------------
// M2: employee import
// ---------------------------------------------------------------------------

const columnIndex = z.number().int().min(0).max(99);

/** field → zero-based column index in the uploaded sheet. staffNo and fullName are required. */
export const importColumnsSchema = z
  .object(
    Object.fromEntries(EMPLOYEE_IMPORT_FIELDS.map((f) => [f, columnIndex.optional()])) as Record<
      EmployeeImportField,
      z.ZodOptional<typeof columnIndex>
    >,
  )
  .strict()
  .refine((c) => c.staffNo !== undefined && c.fullName !== undefined, { message: "staffNo and fullName must be mapped" })
  .refine(
    (c) => {
      const used = Object.values(c).filter((v) => v !== undefined);
      return new Set(used).size === used.length;
    },
    { message: "a column can be mapped to only one field" },
  );

export const importPreviewSchema = z
  .object({
    columns: importColumnsSchema,
    /** Required when the date columns are ambiguous (every day ≤ 12). */
    dateFormat: z.enum(["YMD", "DMY", "MDY"]).optional(),
    /** What to do with rows whose staff number already exists. Never overwritten unless "update". */
    onExisting: z.enum(["skip", "update"]).default("skip"),
  })
  .strict();
export type ImportPreviewInput = z.infer<typeof importPreviewSchema>;

export const importCommitSchema = z
  .object({
    confirm: z.literal(true),
    /** Counts from the preview the user approved; a mismatch means the preview is stale. */
    expected: z.object({ create: z.number().int().min(0), update: z.number().int().min(0) }).strict(),
    /** Rows with errors are skipped only when the user explicitly accepts a partial import. */
    allowErrors: z.boolean().default(false),
  })
  .strict();

export const importRollbackSchema = z.object({ confirm: z.literal(true) }).strict();

// ---------------------------------------------------------------------------
// Response shapes (used for the OpenAPI document)
// ---------------------------------------------------------------------------

export const errorResponseSchema = z.object({ error: z.string(), requestId: z.string() }).passthrough();

export const employeeSchema = z.object({
  id: uuidSchema,
  staffNo: z.string(),
  fullName: z.string(),
  nationality: z.string().nullable(),
  jobTitle: z.string().nullable(),
  branchId: uuidSchema.nullable(),
  departmentId: uuidSchema.nullable(),
  joinedOn: z.iso.date().nullable(),
  leftOn: z.iso.date().nullable(),
  status: z.enum(EMPLOYEE_STATUSES),
  workEmail: z.string().nullable(),
  phone: z.string().nullable(),
  version: z.number().int(),
  updatedAt: z.string(),
});

export const employeePageSchema = z.object({ items: z.array(employeeSchema), next: z.string().nullable() });

export const unitSchema = z.object({ id: uuidSchema, name: z.string() });
export const unitListSchema = z.object({ items: z.array(unitSchema) });

export const importSummarySchema = z.object({
  total: z.number().int(),
  create: z.number().int(),
  update: z.number().int(),
  skip: z.number().int(),
  error: z.number().int(),
});

export const importBatchSchema = z.object({
  id: uuidSchema,
  status: z.enum(IMPORT_STATUSES),
  format: z.enum(["csv", "xlsx"]),
  fileName: z.string().nullable(),
  rowCount: z.number().int(),
  headers: z.array(z.string()),
  createdAt: z.string(),
  summary: importSummarySchema.nullable(),
  suggestedColumns: z.record(z.string(), z.number().int()),
  // dateFormatChosen: the user picked the date format (false: detected from the file).
  options: z.object({ columns: z.record(z.string(), z.number().int()), dateFormat: z.string(), onExisting: z.string(), dateFormatChosen: z.boolean() }).nullable(),
  blockers: z.array(z.string()),
  dateFormat: z.object({ used: z.enum(["YMD", "DMY", "MDY"]).nullable(), ambiguous: z.boolean() }).nullable(),
});

export const importUploadResponseSchema = importBatchSchema.extend({
  sample: z.array(z.array(z.string())),
});

export const importPreviewResponseSchema = z.object({
  id: uuidSchema,
  status: z.literal("validated"),
  summary: importSummarySchema,
  dateFormat: z.object({ used: z.enum(["YMD", "DMY", "MDY"]).nullable(), ambiguous: z.boolean() }),
  canCommit: z.boolean(),
  blockers: z.array(z.string()),
  errors: z.array(z.object({ row: z.number().int(), field: z.string(), code: z.string() })),
});

// ---------------------------------------------------------------------------
// M3: documents, attachments, reminders, notifications
// ---------------------------------------------------------------------------

/** A document number as typed: letters, digits, spaces, "-" and "/". Stored only encrypted. */
export const documentNumberSchema = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => v.replace(/\s+/g, " "))
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9 /-]{0,49}$/, "letters, digits, spaces, - and / only, up to 50 characters"));

const issuingAuthority = z.string().trim().min(1).max(120);

export const documentCreateSchema = z
  .object({
    typeId: uuidSchema,
    /** Required for employee document types, absent for organisation document types. */
    employeeId: uuidSchema.optional(),
    number: documentNumberSchema.optional(),
    issuedOn: z.iso.date().optional(),
    expiresOn: z.iso.date().optional(),
    issuingAuthority: issuingAuthority.optional(),
  })
  .strict()
  .refine((v) => !v.issuedOn || !v.expiresOn || v.expiresOn >= v.issuedOn, { path: ["expiresOn"], message: "expiresOn is before issuedOn" });

export const documentPatchSchema = z
  .object({
    version: z.number().int().positive(),
    number: documentNumberSchema.nullable().optional(),
    issuedOn: z.iso.date().nullable().optional(),
    expiresOn: z.iso.date().nullable().optional(),
    issuingAuthority: issuingAuthority.nullable().optional(),
    /** true archives the document (its pending reminders are cancelled). Archiving is not reversible in M3. */
    archived: z.literal(true).optional(),
  })
  .strict();

export const documentListQuerySchema = z
  .object({
    employeeId: uuidSchema.optional(),
    typeId: uuidSchema.optional(),
    expiry: z.enum(["expired", "due", "valid"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    after: z.string().max(200).optional(),
  })
  .strict();

export const documentTypeSchema = z.object({
  id: uuidSchema,
  code: z.string(),
  name: z.string(),
  subject: z.enum(["employee", "organisation"]),
  hasNumber: z.boolean(),
  reminderOffsets: z.array(z.number().int()),
  builtIn: z.boolean(),
});

export const documentSchema = z.object({
  id: uuidSchema,
  typeId: uuidSchema,
  typeCode: z.string(),
  subject: z.enum(["employee", "organisation"]),
  employeeId: uuidSchema.nullable(),
  employeeStaffNo: z.string().nullable(),
  employeeName: z.string().nullable(),
  /** Only the last 4 characters, e.g. "•••• 4567". The full number needs document.number.read. */
  numberMasked: z.string().nullable(),
  issuedOn: z.iso.date().nullable(),
  expiresOn: z.iso.date().nullable(),
  issuingAuthority: z.string().nullable(),
  source: z.enum(["employer", "agency", "self"]),
  expiry: z.object({ status: z.enum(EXPIRY_STATUSES), daysLeft: z.number().int().nullable() }),
  archived: z.boolean(),
  version: z.number().int(),
  updatedAt: z.string(),
});

export const documentPageSchema = z.object({ items: z.array(documentSchema), next: z.string().nullable() });

export const reminderSchema = z.object({
  id: uuidSchema,
  expiresOn: z.iso.date(),
  offsetDays: z.number().int(),
  dueOn: z.iso.date(),
  dueAt: z.string(),
  status: z.enum(["pending", "processing", "sent", "no_recipients", "cancelled"]),
  sentAt: z.string().nullable(),
  recipientCount: z.number().int().nullable(),
  cancelReason: z.string().nullable(),
});

export const attachmentSchema = z.object({
  id: uuidSchema,
  fileName: z.string().nullable(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  scanStatus: z.enum(["pending", "clean", "infected", "error"]),
  createdAt: z.string(),
});

export const downloadLinkSchema = z.object({ url: z.string(), expiresAt: z.string() });

export const notificationSchema = z.object({
  id: uuidSchema,
  kind: z.enum(["document.expiry", "case.update", "renewal.submitted", "renewal.reviewed"]),
  documentId: uuidSchema.nullable(),
  data: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  readAt: z.string().nullable(),
});

/** M9.1: OIDC sign-in and sessions (ADR-019). */
export const sessionCreateSchema = z.object({ idToken: z.string().min(1).max(16_384), nonce: z.string().min(32).max(128) }).strict();
export const sessionSchema = z.object({ token: z.string(), expiresIn: z.number().int() });
export const sessionSwitchSchema = z.object({ orgId: uuidSchema }).strict();

/** M8.2: email on/off per category for the caller. In-app notifications are always on. */
export const notificationPreferencesSchema = z
  .object({ emailDocumentExpiry: z.boolean(), emailCaseUpdates: z.boolean(), emailRenewals: z.boolean() })
  .strict();
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

export const notificationListQuerySchema = z
  .object({ unread: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) })
  .strict();

// ---------------------------------------------------------------------------
// M4: delegations, agency clients, renewal cases, quotes
// ---------------------------------------------------------------------------
export const delegationCreateSchema = z
  .object({
    agencyOrgId: uuidSchema,
    /** Payroll is never implied: it must be listed explicitly, like every other scope. */
    scopes: z.array(z.enum(DELEGATION_SCOPES)).min(1).max(DELEGATION_SCOPES.length)
      .refine((v) => new Set(v).size === v.length, "scopes must not repeat"),
    expiresAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export const delegationSchema = z.object({
  id: uuidSchema,
  agencyOrgId: uuidSchema,
  agencyName: z.string().nullable(),
  clientOrgId: uuidSchema,
  clientName: z.string().nullable(),
  scopes: z.array(z.enum(DELEGATION_SCOPES)),
  grantedAt: z.string(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  active: z.boolean(),
});

/** What an agency sees of a client's employee: basic identification only, no contact details. */
export const clientEmployeeSchema = z.object({
  id: uuidSchema,
  staffNo: z.string(),
  fullName: z.string(),
  nationality: z.string().nullable(),
  jobTitle: z.string().nullable(),
  status: z.string(),
});

export const pageQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(200).default(50), after: z.string().max(200).optional() })
  .strict();

export const caseCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    serviceType: z.enum(CASE_SERVICE_TYPES),
    /** Required for an agency (which client the case is for); must be absent for a company's own case. */
    clientOrgId: uuidSchema.optional(),
    documentId: uuidSchema.optional(),
    employeeId: uuidSchema.optional(),
    dueOn: z.iso.date().optional(),
    assigneeUserId: uuidSchema.optional(),
    checklist: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  })
  .strict();

export const casePatchSchema = z
  .object({
    version: z.number().int().positive(),
    title: z.string().trim().min(1).max(200).optional(),
    dueOn: z.iso.date().nullable().optional(),
    assigneeUserId: uuidSchema.nullable().optional(),
  })
  .strict();

export const caseStatusSchema = z
  .object({
    version: z.number().int().positive(),
    status: z.enum(CASE_STATUSES),
    note: z.string().trim().min(1).max(1000).optional(),
    /** On completion of a renewal linked to a document: the new expiry date (reminders are re-planned). */
    newExpiresOn: z.iso.date().optional(),
  })
  .strict();

export const caseCommentSchema = z
  .object({
    body: z.string().trim().min(1).max(4000),
    /** internal = visible only to your own organisation. A client's comments are always shared. */
    visibility: z.enum(["internal", "shared"]).default("shared"),
  })
  .strict();

export const checklistToggleSchema = z.object({ done: z.boolean() }).strict();

const qar = z.number().min(0).max(10_000_000).refine((v) => Number.isInteger(Math.round(v * 100)) && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "at most 2 decimals");

export const quoteCreateSchema = z
  .object({ agencyFee: qar, governmentFee: qar, note: z.string().trim().min(1).max(1000).optional() })
  .strict();

export const quoteDecisionSchema = z.object({ decision: z.enum(["approved", "rejected"]) }).strict();

export const caseListQuerySchema = z
  .object({
    status: z.enum(CASE_STATUSES).optional(),
    clientOrgId: uuidSchema.optional(),
    assignee: z.union([z.literal("me"), uuidSchema]).optional(),
    open: z.enum(["true", "false"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    after: z.string().max(200).optional(),
  })
  .strict();

export const caseSchema = z.object({
  id: uuidSchema,
  refNo: z.string(),
  title: z.string(),
  serviceType: z.enum(CASE_SERVICE_TYPES),
  status: z.enum(CASE_STATUSES),
  clientOrgId: uuidSchema,
  agencyOrgId: uuidSchema.nullable(),
  documentId: uuidSchema.nullable(),
  employeeId: uuidSchema.nullable(),
  assigneeUserId: uuidSchema.nullable(),
  dueOn: z.iso.date().nullable(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  closedAt: z.string().nullable(),
});

export const casePageSchema = z.object({ items: z.array(caseSchema), next: z.string().nullable() });

export const quoteSchema = z.object({
  id: uuidSchema,
  agencyFee: z.number(),
  governmentFee: z.number(),
  total: z.number(),
  currency: z.literal("QAR"),
  note: z.string().nullable(),
  status: z.enum(["sent", "approved", "rejected", "withdrawn"]),
  sentAt: z.string(),
  decidedAt: z.string().nullable(),
});

export const caseDetailSchema = caseSchema.extend({
  /** Agency cases only: whether the agency still has access. When false, the client may cancel. */
  agencyAccessActive: z.boolean().nullable(),
  checklist: z.array(z.object({ id: uuidSchema, label: z.string(), position: z.number().int(), done: z.boolean(), doneAt: z.string().nullable() })),
  events: z.array(
    z.object({ id: uuidSchema, kind: z.string(), visibility: z.enum(["internal", "shared"]), actorOrgId: uuidSchema, actorUserId: uuidSchema.nullable(), payload: z.record(z.string(), z.unknown()), createdAt: z.string() }),
  ),
  quotes: z.array(quoteSchema),
});

export const caseBoardSchema = z.object({
  columns: z.array(z.object({ status: z.enum(CASE_STATUSES), count: z.number().int(), items: z.array(caseSchema) })),
});

// ---------------------------------------------------------------------------
// M5: required documents, reports, calendar, platform administration, break-glass support
// ---------------------------------------------------------------------------
export const requirementCreateSchema = z.object({ typeId: uuidSchema }).strict();
export const requirementPatchSchema = z.object({ active: z.boolean() }).strict();
export const requirementSchema = z.object({
  id: uuidSchema,
  typeId: uuidSchema,
  typeCode: z.string(),
  typeName: z.string(),
  subject: z.enum(["employee", "organisation"]),
  active: z.boolean(),
});

export const reportQuerySchema = z
  .object({
    /** expiring report only: how far ahead to look. */
    withinDays: z.coerce.number().int().min(1).max(365).default(30),
    format: z.enum(["json", "csv"]).default("json"),
  })
  .strict();

export const reportItemSchema = z.object({
  typeCode: z.string(),
  typeName: z.string(),
  subject: z.enum(["employee", "organisation"]),
  employeeId: uuidSchema.nullable(),
  staffNo: z.string().nullable(),
  employeeName: z.string().nullable(),
  documentId: uuidSchema.nullable(),
  expiresOn: z.iso.date().nullable(),
  daysLeft: z.number().int().nullable(),
});
export const reportSchema = z.object({
  report: z.enum(["expiring", "overdue", "missing"]),
  today: z.iso.date(),
  count: z.number().int(),
  items: z.array(reportItemSchema),
});

export const calendarQuerySchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .strict()
  .refine((v) => v.to >= v.from && (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 92, { message: "to must be on or after from, at most 92 days later" });
export const calendarSchema = z.object({
  items: z.array(
    z.object({
      date: z.iso.date(),
      kind: z.enum(["document_expiry", "case_due"]),
      documentId: uuidSchema.nullable(),
      caseId: uuidSchema.nullable(),
      title: z.string(),
      employeeName: z.string().nullable(),
    }),
  ),
});

export const platformOrgsQuerySchema = z.object({ verified: z.enum(["true", "false"]).optional() }).strict();
export const platformVerifySchema = z.object({ verified: z.boolean() }).strict();
export const platformOrgSchema = z.object({
  id: uuidSchema,
  kind: z.enum(["company", "agency"]),
  legalName: z.string(),
  crNo: z.string().nullable(),
  verified: z.boolean(),
  createdAt: z.string(),
  /** Somebody has accepted an invitation, so the organisation manages its own members. */
  joined: z.boolean(),
});
const adminEmail = z.string().trim().toLowerCase().email().max(254);
export const platformInviteAdminSchema = z.object({ adminEmail }).strict();
export const platformOrgCreateSchema = z
  .object({
    kind: z.enum(["company", "agency"]),
    legalName: z.string().trim().min(1).max(200),
    crNo: z.string().trim().regex(/^[A-Za-z0-9/-]{1,30}$/),
    adminEmail,
  })
  .strict();

export const supportRequestCreateSchema = z
  .object({
    targetOrgId: uuidSchema,
    /** The support ticket this access is for, e.g. SUP-1042. */
    ticketRef: z.string().trim().regex(/^[A-Za-z0-9-]{3,40}$/),
    reason: z.string().trim().min(10).max(500),
  })
  .strict();
export const supportAccessSchema = z.object({
  id: uuidSchema,
  targetOrgId: uuidSchema,
  requestedBy: uuidSchema,
  ticketRef: z.string(),
  reason: z.string(),
  status: z.enum(["requested", "approved", "denied", "revoked"]),
  active: z.boolean(),
  requestedAt: z.string(),
  decidedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
});

// ---------------------------------------------------------------------------
// M8: employee self-service
// ---------------------------------------------------------------------------

/** HR grants self-service to an employee by inviting their email (employee.write + member.invite). */
export const selfServiceGrantSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254) }).strict();

export const selfServiceStatusSchema = z.object({
  /** none: not offered; invited: email invited, not yet signed in; active: linked to a signed-in user; suspended: access removed. */
  status: z.enum(["none", "invited", "active", "suspended"]),
  email: z.string().nullable(),
});

/** A worker reports that a document was renewed; HR accepts (which updates the document) or rejects. */
export const renewalSubmitSchema = z
  .object({ newExpiresOn: z.iso.date(), note: z.string().trim().min(1).max(500).optional() })
  .strict();

export const renewalRejectSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict();

export const renewalSubmissionSchema = z.object({
  id: uuidSchema,
  documentId: uuidSchema,
  documentType: z.string(),
  employeeId: uuidSchema,
  employeeName: z.string(),
  staffNo: z.string(),
  currentExpiresOn: z.iso.date().nullable(),
  newExpiresOn: z.iso.date(),
  note: z.string().nullable(),
  status: z.enum(["pending", "accepted", "rejected"]),
  reason: z.string().nullable(),
  createdAt: z.string(),
  reviewedAt: z.string().nullable(),
  /** M8.1: the photo or PDF the worker attached, if any. HR can open it once scanned clean. */
  file: z
    .object({ attachmentId: uuidSchema, scanStatus: z.enum(["pending", "clean", "infected", "error"]), contentType: z.string(), sizeBytes: z.number().int() })
    .nullable(),
});
export const renewalSubmissionListSchema = z.object({ items: z.array(renewalSubmissionSchema) });
export const renewalListQuerySchema = z.object({ status: z.enum(["pending", "accepted", "rejected"]).default("pending") }).strict();

/** What a worker sees about themselves. No document numbers, no files: expiry information only. */
export const selfViewSchema = z.object({
  employee: z.object({ id: uuidSchema, staffNo: z.string(), fullName: z.string(), jobTitle: z.string().nullable(), status: z.string() }),
  documents: z.array(
    z.object({
      id: uuidSchema,
      typeCode: z.string(),
      typeName: z.string(),
      expiresOn: z.iso.date().nullable(),
      expiry: z.object({ status: z.enum(EXPIRY_STATUSES), daysLeft: z.number().int().nullable() }),
      pendingSubmission: z.object({ id: uuidSchema, newExpiresOn: z.iso.date(), createdAt: z.string() }).nullable(),
    }),
  ),
  submissions: z.array(renewalSubmissionSchema),
});

// ---------------------------------------------------------------------------
// M11: salaries and WPS
// ---------------------------------------------------------------------------

const eid = z.string().trim().regex(/^[0-9]{7,8}$/);
const bankCode = z.string().regex(/^[A-Z]{3}$/);
const bankAccount = z.string().max(60).transform((v) => v.replace(/[\s-]/g, "").toUpperCase()).refine((v) => /^[A-Z0-9]{4,29}$/.test(v), "letters and digits only");
const basicSalary = qar.refine((v) => v >= 0.01, "must be more than 0");

/** An omitted IBAN or account keeps the one on record. */
export const payrollEmployerPutSchema = z.object({ employerEid: eid, payerEid: eid, payerBank: bankCode, payerIban: bankAccount.optional() }).strict();
export const payrollEmployerSchema = z.object({ employerEid: z.string(), payerEid: z.string(), payerBank: z.string(), ibanMasked: z.string() });
export const employeePayPutSchema = z.object({ basic: basicSalary, housing: qar, food: qar, transport: qar, bank: bankCode, account: bankAccount.optional() }).strict();
export const employeePaySchema = z.object({ basic: z.number(), housing: z.number(), food: z.number(), transport: z.number(), bank: z.string(), accountMasked: z.string() });
export const payrollCreateSchema = z.object({ month: z.string().regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/) }).strict();
export const payrollLinePatchSchema = z
  .object({
    included: z.boolean(),
    days: z.number().int().min(0).max(999),
    basic: basicSalary,
    housing: qar,
    food: qar,
    transport: qar,
    overtime: qar,
    overtimeHours: z.number().min(0).max(744),
    otherIncome: qar,
    deductions: qar,
    deductionCode: z.enum(["01", "02", "03", "04", "99"]).nullable(),
    paymentType: z.enum(["Normal Payment", "Settlement Payment", "Partial Payment", "Delayed Payment"]).nullable(),
    notes: z.string().trim().max(300).nullable(),
  })
  .strict();
export const payrollApproveSchema = z.object({ fingerprint: z.string().min(1).max(100) }).strict();
export const payrollListSchema = z.object({ items: z.array(z.object({ id: uuidSchema, month: z.string(), approved: z.boolean() })) });
export const payrollSchema = z.object({
  id: uuidSchema,
  month: z.string(),
  approved: z.boolean(),
  canApprove: z.boolean(),
  downloadsEnabled: z.boolean(),
  total: z.number(),
  fingerprint: z.string(),
  lines: z.array(payrollLinePatchSchema.extend({ employeeId: uuidSchema, staffNo: z.string(), fullName: z.string(), accountMasked: z.string(), net: z.number() })),
  missing: z.array(z.object({ employeeId: uuidSchema, staffNo: z.string(), fullName: z.string() })),
  issues: z.array(z.object({ employeeId: uuidSchema.nullable(), level: z.enum(["error", "warning"]), code: z.string() })),
  files: z.array(
    z.object({
      id: uuidSchema, fileName: z.string(), records: z.number(), total: z.number(), approvedBy: z.string(), approvedAt: z.string(),
      downloadedAt: z.string().nullable(), withdrawnAt: z.string().nullable(),
    }),
  ),
});
