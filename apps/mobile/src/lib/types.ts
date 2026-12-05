// The worker's side of the API (docs/api/openapi.json).
import type { LEAVE_TYPES, STAFF_REQUEST_TYPES } from "@saqrih/types";
import type { Expiry } from "./ui";

type Scan = "pending" | "clean" | "infected" | "error";
export interface SelfView {
  employee: { staffNo: string; fullName: string; jobTitle: string | null };
  documents: { id: string; typeName: string; expiresOn: string | null; expiry: Expiry; pendingSubmission: { id: string; newExpiresOn: string } | null }[];
  submissions: { id: string; documentId: string; newExpiresOn: string; status: "pending" | "accepted" | "rejected"; reason: string | null; file: { scanStatus: Scan } | null }[];
}
export type RequestType = (typeof STAFF_REQUEST_TYPES)[number];
export type RequestStatus = "open" | "in_progress" | "done" | "declined" | "withdrawn";
export interface StaffRequest { id: string; type: RequestType; urgent: boolean; status: RequestStatus; dueOn: string | null; createdAt: string }
export interface StaffRequestDetail extends StaffRequest {
  events: { fromWorker: boolean; status: RequestStatus | null; text: string | null; createdAt: string }[];
  files: { id: string; fileName: string | null; scanStatus: Scan; fromWorker: boolean }[];
}
export type LeaveType = (typeof LEAVE_TYPES)[number];
export interface LeaveView {
  balance: number | null;
  items: { id: string; type: LeaveType; startsOn: string; endsOn: string; days: number; status: "pending" | "approved" | "rejected" | "cancelled"; reason: string | null }[];
}
export const PAY_PARTS = ["basic", "housing", "food", "transport", "overtime", "otherIncome", "deductions"] as const;
export type Payslip = Record<(typeof PAY_PARTS)[number] | "days" | "net", number> & { month: string; deductionCode: string | null };
export interface Notes { items: { id: string; kind: string; data: Record<string, unknown>; createdAt: string; readAt: string | null }[]; unread: number }
