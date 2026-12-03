# ADR-019: Provider-neutral OIDC sign-in and server-side sessions

Status: **Implemented offline (M9.1), pending owner review.** It does not choose a provider: ADR-004 (Keycloak) is still open.

## Decision
- The web server runs the standard OpenID Connect authorization-code flow with PKCE, `state` and `nonce`. No token reaches browser JavaScript.
- The API verifies the ID token (signature from the provider's published keys, issuer, audience, age, nonce; RS256/PS256/ES256 only). It then issues its own opaque session token, valid for 8 hours. Only the token's hash is stored.
- Every request looks the session up, so sign-out takes effect at once. The session holds the selected workspace; the existing tenant guards are unchanged.
- **Invitation only.** An unknown person gets in only if their verified email was invited. First sign-in accepts the invitation and, for workers, links their employee record.
- An existing user is linked by verified email once. After that only the provider's permanent subject id counts, so a reused email address can't take over an account.
- Accepting an invitation as company admin, agency owner or platform admin makes MFA mandatory.
- The app database role can't read the session or identity tables, only call four functions.

## Consequences
- A provider must send `email_verified: true`, and MFA as `amr: ["mfa"]` or an `acr` value listed in `OIDC_MFA_ACR`.
- Each request costs one extra indexed database read.
- The first admin of a new organisation must be invited by an operator in the database.
- Development sign-in and OIDC can't be on at the same time.

## M9.2 amendment (2026-12-04)
- The web server ends the provider's own session as soon as it has the ID token. Left open, it blocked the next person on a shared computer. It uses the refresh token, which is then thrown away.
- `OIDC_MFA_SETUP` adds a "Set up two-step verification" link for people whose role needs it.

## M9.3 amendment (2026-12-04)
- The worker creates the Keycloak account for each invitation; Keycloak sends the set-up link. The API never holds Keycloak admin rights.
- Someone whose address is already verified gets a plain email instead, never a password reset.
- Pending invitations can be cancelled. The database lets the app delete only those, never a real member.
