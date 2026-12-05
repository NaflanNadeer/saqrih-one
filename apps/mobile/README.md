# Saqrih One employee app

See ADR-008 for the design.

| To | Run |
| --- | --- |
| Try it in a browser, with made-up people | `pnpm demo` in the project folder, then open http://127.0.0.1:3002 |
| Test it | `pnpm build` in the project folder, then `pnpm test` here |
| Check the Android and iOS code | `npx expo export --platform android --platform ios --output-dir dist-native` |

## Test it on an Android phone
The test version uses made-up data and reaches this computer through the USB cable only.

1. **Build it:** `node scripts/build-android.mjs <short folder>`, with `ANDROID_HOME` (Android SDK) and `JAVA_HOME` (JDK 17) set.
2. **Prepare the phone, once:** open Settings > About phone and tap *Build number* seven times. Then turn on *USB debugging* under Developer options.
3. **Connect the phone** by USB and run `node scripts/phone-test.mjs`, with `ANDROID_HOME`, `KEYCLOAK_HOME` and `KEYCLOAK_JAVA` (Java 21) set. It installs the app and shows the email and password to use.

Then check what the browser preview can't:
- [ ] Sign-in opens the phone's browser and comes back to the app.
- [ ] Closing and reopening the app keeps you signed in.
- [ ] Reporting a renewal with a photo taken in the app.
- [ ] Choosing a photo and a PDF for a request.
- [ ] Opening a file from a request in another app.
- [ ] Arabic: text, back link and tabs run from right to left.
- [ ] The keyboard doesn't cover the field you are typing in.
- [ ] The phone's own back button.
- [ ] A calculator works in flight mode.
- [ ] Signing out, then signing in again asks for the password.

Afterwards, remove the app and turn USB debugging off.

## Before a published version
1. A public https address for the API and Keycloak. Set them as `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_OIDC_ISSUER` when building.
2. `OIDC_MOBILE_CLIENT_ID=saqrih-mobile` for the API. A Keycloak realm that already exists also needs the `saqrih-mobile` client from `infra/keycloak/realm-saqrih.json`.
3. A release signing key, and a Google Play account, for Android. An iPhone build needs a Mac or a paid build service, and an Apple developer account.
4. An app icon and a splash screen.
