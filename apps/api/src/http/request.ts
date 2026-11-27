import type { Request } from "express";
import type { Permission, TenantContext } from "@saqrih/types";
import type { ActiveDelegation } from "../auth/delegation.guard";
import type { VerifiedToken } from "../auth/token";

/** Express request after our middleware and guards have run. */
export interface AppRequest extends Request {
  requestId: string;
  auth?: VerifiedToken;
  tenant?: TenantContext & { roleKey: string };
  /** Set by DelegationGuard on agency routes about a client. */
  delegation?: ActiveDelegation;
}

export function requireTenant(req: AppRequest): TenantContext & { roleKey: string } {
  if (!req.tenant) throw new Error("tenant context missing: route is not behind TenantGuard");
  return req.tenant;
}

export function requireAuth(req: AppRequest): VerifiedToken {
  if (!req.auth) throw new Error("auth missing: route is not behind AuthGuard");
  return req.auth;
}

export type { Permission };

export function requireDelegation(req: AppRequest): ActiveDelegation {
  if (!req.delegation) throw new Error("delegation missing: route is not behind DelegationGuard");
  return req.delegation;
}
