import { BUILT_IN_ROLES, type Permission } from "@saqrih/types";

/**
 * What a role can do, used ONLY to decide which links and forms to show, so nobody is offered an
 * action that will always be refused. The API enforces every permission regardless.
 */
export function can(role: string, p: Permission): boolean {
  return ((BUILT_IN_ROLES as Record<string, readonly string[]>)[role] ?? []).includes(p);
}
