# Keycloak for Saqrih One

`realm-saqrih.json` sets up the whole sign-in service (ADR-004, ADR-019). Tested with Keycloak 26.8.2 on Java 21.

## Settings Keycloak needs when it first starts
| Variable | Value |
| --- | --- |
| `SAQRIH_WEB_URL` | The web app's public address, no trailing slash |
| `SAQRIH_CLIENT_SECRET` | A long random secret; the web app's `OIDC_CLIENT_SECRET` is the same value |
| `SAQRIH_INVITE_SECRET` | Another long random secret; the worker's `KEYCLOAK_INVITE_SECRET` is the same value |
| `SAQRIH_SMTP_HOST`, `_PORT`, `_FROM`, `_USER`, `_PASSWORD` | The email service. Optional: `_AUTH`, `_STARTTLS` (both default to `true`) |

Copy the file to Keycloak's `data/import` folder and start with `--import-realm`. The import happens once: later changes to the file don't reach a realm that already exists.

## Settings for Saqrih One
| Variable | API | Web | Value |
| --- | --- | --- | --- |
| `OIDC_ISSUER` | yes | yes | `https://<keycloak>/realms/saqrih` |
| `OIDC_CLIENT_ID` | yes | yes | `saqrih-web` |
| `OIDC_MOBILE_CLIENT_ID` | yes | | `saqrih-mobile`, to allow sign-in from the mobile app |
| `OIDC_CLIENT_SECRET` | | yes | as above |
| `OIDC_MFA_SETUP` | | yes | `kc_action=CONFIGURE_TOTP` |
| `WEB_PUBLIC_URL` | | yes | as `SAQRIH_WEB_URL` |
| `DEV_AUTH_ENABLED` | `false` | | |

The worker needs `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `KEYCLOAK_INVITE_SECRET`. Give that secret to the worker only: it can manage every account in the realm. The worker must be able to reach Keycloak's `/admin` address.

## Giving someone an account
Invite them in Saqrih One (Members, or the employee's page). The worker creates the account and Keycloak emails a link that lasts 3 days. "Send the email again" makes a new one, at most once an hour.

Saqrih staff create a new organisation and invite its first admin from the Organisations page.

Only the very first Saqrih staff member is set up by hand: invite them in the database (`membership` in the platform organisation), then add a Keycloak user with the **same email**, leave "Email verified" off, and use Credentials → Credential reset → **Verify Email** and **Update Password**.

**Keep self-registration off.** If it were on, a stranger could register an invited person's email with their own password, and the invited person could activate that account by clicking the confirmation email.

## Before real users
- Run `kc.sh start` (not `start-dev`) behind HTTPS with its own PostgreSQL database, and back that database up.
- Replace the bootstrap admin with named admins who use two-step verification. Don't expose `/admin` to the internet.
- Install Keycloak security updates as they come out.

## Test
From `apps/web`, with PostgreSQL running and the project built:
`KEYCLOAK_HOME=<unpacked keycloak> JAVA_HOME=<java 21> node --test test/keycloak.test.mjs`. Without these variables it is skipped.
