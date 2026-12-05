import { Redirect } from "expo-router";

/** Where the system browser returns after sign-in. The sign-in itself is finished by lib/oidc.ts. */
export default function SignedIn() {
  return <Redirect href="/" />;
}
