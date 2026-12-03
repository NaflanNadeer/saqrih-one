# ADR-004: Identity provider

Status: **Accepted: Keycloak.** Approved by the owner on 2026-12-04 and tested locally in M9.2. Hosting isn't chosen or bought.

## Requirements
- OIDC
- MFA: TOTP, passkeys
- Phone-number OTP
- Google and Apple sign-in
- Device sessions and revocation
- Self-hostable in the chosen Qatar region
- An admin console for support
- Fits our own org/membership model; the IdP must not own tenancy

## Options

| | Keycloak (self-hosted) | Ory Kratos + Hydra (self-hosted) | Managed SaaS IdP |
| --- | --- | --- | --- |
| OIDC / social login | Built in | Hydra provides OIDC; Kratos handles social sign-in | Built in |
| MFA (TOTP, WebAuthn) | Built in | Built in | Built in |
| Phone OTP | Needs an SMS provider extension | SMS code via a courier integration | Usually built in |
| Admin console | Full UI | API-first; minimal UI | Full UI |
| Hosting in Qatar | Yes (containers) | Yes (containers) | Depends on vendor region; often not in Qatar |
| Operating cost | JVM, heavier on memory; mature | Lighter Go services; more assembly | Per active user |

## Recommendation
Keycloak, self-hosted in the same Doha region as the API.
- It has the most complete feature set without custom UI work.
- It satisfies data residency if counsel requires it.
- Tenancy stays in our database (`membership`). Keycloak issues identity only.
- The API trades the dev `TokenVerifier` for an OIDC/JWKS verifier with no change to the guards.

## Still to check before production
1. Run a 2-day spike: phone OTP via an SMS provider that delivers to Qatar numbers, Apple sign-in, and token lifetimes.
2. Measure memory on the target VM size.
3. ~~Get owner approval.~~ Done.

## Consequences if accepted
- Ops must run, patch and back up Keycloak.
- The dev token issuer stays for local tests only. Config refuses it in production (enforced in M1).
