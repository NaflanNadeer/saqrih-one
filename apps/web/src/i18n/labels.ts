import type { Lang } from "./messages";

/**
 * Display names for the API's stable enum values (roles, statuses, service types). The value itself is
 * never translated or sent back; only its label. Arabic is a draft like the rest of the catalogue.
 * Unknown values (a status added later) fall back to the value with underscores as spaces.
 */
type Groups = "relationship" | "referralStatus" | "renewalStatus" | "employeeStatus" | "quoteStatus" | "role" | "caseStatus" | "serviceType" | "importStatus" | "memberStatus" | "reminderStatus" | "grantStatus" | "caseEvent";
type Table = Record<Groups, Record<string, string>>;

const en: Table = {
  referralStatus: { none: "No reward (not a paying plan)", pending: "Waiting for their first payment", eligible: "Reward due", rewarded: "Reward given", rejected: "Not eligible" },
  relationship: { self: "Me", spouse: "Spouse", child: "Child", parent: "Parent", sibling: "Brother or sister", other: "Other" },
  renewalStatus: { pending: "Waiting for HR", accepted: "Accepted", rejected: "Not accepted" },
  employeeStatus: { active: "Active", inactive: "Inactive", left: "Left" },
  quoteStatus: { sent: "Awaiting approval", approved: "Approved", rejected: "Rejected", withdrawn: "Withdrawn" },
  role: {
    company_admin: "Company admin", hr_manager: "HR manager", pro_officer: "PRO officer", finance: "Finance", auditor: "Auditor",
    agency_owner: "Agency owner", agency_officer: "Agency officer", platform_admin: "Saqrih admin", platform_support: "Saqrih support", employee_self: "Employee (self-service)", personal_owner: "Personal account",
  },
  caseStatus: { new: "New", awaiting_documents: "Awaiting documents", in_progress: "In progress", submitted: "Submitted", completed: "Completed", cancelled: "Cancelled" },
  serviceType: {
    qid_renewal: "QID renewal", passport_renewal: "Passport renewal", residence_permit_renewal: "Residence permit renewal", work_permit: "Work permit",
    visa: "Visa", health_card_renewal: "Health card renewal", cr_renewal: "CR renewal", trade_licence_renewal: "Trade licence renewal",
    establishment_card_renewal: "Establishment card renewal", other: "Other",
  },
  importStatus: { uploaded: "Uploaded", validated: "Checked", committed: "Imported", rolled_back: "Undone" },
  memberStatus: { active: "Active", invited: "Invited", suspended: "Suspended" },
  reminderStatus: { pending: "Planned", processing: "Sending", sent: "Sent", no_recipients: "No one to notify", cancelled: "Cancelled" },
  grantStatus: { requested: "Requested", approved: "Approved", denied: "Denied", revoked: "Revoked" },
  caseEvent: {
    created: "Created", status: "Status changed", comment: "Comment", assigned: "Assigned", checklist: "Checklist", updated: "Updated",
    quote_sent: "Quote sent", quote_approved: "Quote approved", quote_rejected: "Quote rejected", quote_withdrawn: "Quote withdrawn", document_renewed: "Document renewed",
  },
};

const ar: Table = {
  referralStatus: { none: "لا مكافأة (ليست باقة مدفوعة)", pending: "بانتظار أول دفعة", eligible: "المكافأة مستحقة", rewarded: "مُنحت المكافأة", rejected: "غير مؤهل" },
  relationship: { self: "أنا", spouse: "الزوج/الزوجة", child: "ابن/ابنة", parent: "أحد الوالدين", sibling: "أخ/أخت", other: "آخر" },
  renewalStatus: { pending: "بانتظار الموارد البشرية", accepted: "مقبول", rejected: "غير مقبول" },
  employeeStatus: { active: "نشط", inactive: "غير نشط", left: "غادر" },
  quoteStatus: { sent: "بانتظار الموافقة", approved: "موافق عليه", rejected: "مرفوض", withdrawn: "مسحوب" },
  role: {
    company_admin: "مدير الشركة", hr_manager: "مدير الموارد البشرية", pro_officer: "مسؤول العلاقات العامة", finance: "المالية", auditor: "مدقق",
    agency_owner: "مالك الوكالة", agency_officer: "موظف الوكالة", platform_admin: "مسؤول صقرة", platform_support: "دعم صقرة", employee_self: "موظف (خدمة ذاتية)", personal_owner: "حساب شخصي",
  },
  caseStatus: { new: "جديد", awaiting_documents: "بانتظار المستندات", in_progress: "قيد التنفيذ", submitted: "مُقدَّم", completed: "مكتمل", cancelled: "ملغى" },
  serviceType: {
    qid_renewal: "تجديد البطاقة الشخصية", passport_renewal: "تجديد جواز السفر", residence_permit_renewal: "تجديد الإقامة", work_permit: "تصريح العمل",
    visa: "تأشيرة", health_card_renewal: "تجديد البطاقة الصحية", cr_renewal: "تجديد السجل التجاري", trade_licence_renewal: "تجديد الرخصة التجارية",
    establishment_card_renewal: "تجديد بطاقة المنشأة", other: "أخرى",
  },
  importStatus: { uploaded: "مرفوع", validated: "تم الفحص", committed: "تم الاستيراد", rolled_back: "تم التراجع" },
  memberStatus: { active: "نشط", invited: "مدعو", suspended: "موقوف" },
  reminderStatus: { pending: "مخطط", processing: "قيد الإرسال", sent: "أُرسل", no_recipients: "لا يوجد من يُبلَّغ", cancelled: "ملغى" },
  grantStatus: { requested: "مطلوب", approved: "موافق عليه", denied: "مرفوض", revoked: "مسحوب" },
  caseEvent: {
    created: "أُنشئ", status: "تغيّرت الحالة", comment: "تعليق", assigned: "إسناد", checklist: "قائمة التحقق", updated: "تحديث",
    quote_sent: "أُرسل عرض السعر", quote_approved: "تمت الموافقة على العرض", quote_rejected: "رُفض العرض", quote_withdrawn: "سُحب العرض", document_renewed: "جُدّد المستند",
  },
};

export type Labeller = (group: Groups, value: string) => string;

export function labeller(lang: Lang): Labeller {
  const table = lang === "ar" ? ar : en;
  return (group, value) => table[group][value] ?? en[group][value] ?? value.replace(/_/g, " ");
}

/** For tests: every group has the same keys in both languages. */
export const LABEL_TABLES = { en, ar };
