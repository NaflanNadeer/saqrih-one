# ADR-008: Mobile app

Status: Accepted (M13.1).

## Decision
- **One app for Android and iPhone**, written with Expo and React Native (`apps/mobile`). It is for employees only; companies and agencies use the website.
- **Sign-in happens in the phone's own browser**, with an authorization code and PKCE. The app has its own Keycloak client, `saqrih-mobile`, and holds no secret. The API accepts that client only when `OIDC_MOBILE_CLIENT_ID` is set.
- **The same session as the website:** 8 hours, ended on the server at sign-out. It is kept in the phone's keychain, for this device only.
- **No data is stored on the phone** except the session, the language and the last file opened. That file is deleted when the next one is opened, at sign-out, and when the app starts without a session.
- **Shared with the website:** the API, the texts (`packages/i18n`) and the calculators (`packages/calculations`), which run on the phone without a connection.
- **A browser preview** (`scripts/preview.mjs`) serves the demo and the tests. Its demo sign-in is in `platform.web.ts`, which Android and iOS builds never include.

## Consequences
- A release build needs `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_OIDC_ISSUER`, and stops at start if either isn't https.
- Anything that differs between phone and preview belongs in `platform.ts` and `platform.web.ts`. The preview can't test the camera, the keychain, the share screen or the return from the system browser.
- An 8-hour session means signing in about once a day. Longer sessions need a decision on lost phones first.
