/**
 * Whether roles that normally need two-step verification (MFA_ROLES: company and agency admins, Saqrih
 * administrators) are refused without it. On by default; MFA_REQUIRED=off is the deployment owner's choice
 * (for example a pilot where the sign-in provider has no two-step verification set up).
 */
export class MfaPolicy {
  constructor(readonly enforced: boolean) {}
}
