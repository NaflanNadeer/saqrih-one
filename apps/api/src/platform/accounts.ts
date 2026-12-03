/** Creates sign-in accounts for invited people (ADR-004, ADR-019). */
export abstract class AccountProvider {
  /** "emailed": the provider sent the set-up link. "has_account": they can already sign in, so nothing was sent. */
  abstract invite(email: string, needsMfa: boolean): Promise<"emailed" | "has_account">;
}

interface KeycloakUser { id: string; enabled: boolean; emailVerified: boolean }

/** Keycloak, through the realm's `saqrih-invites` service account (infra/keycloak). Used only by the worker. */
export class KeycloakAccounts extends AccountProvider {
  private readonly admin: string;

  constructor(private readonly issuer: string, private readonly webClientId: string, private readonly secret: string) {
    super();
    this.admin = issuer.replace("/realms/", "/admin/realms/");
  }

  private async call(url: string, init: RequestInit): Promise<Response> {
    const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
    // Status only: a response body may repeat the email address.
    if (!res.ok) throw new Error(`keycloak ${res.status}`);
    return res;
  }

  async invite(email: string, needsMfa: boolean): Promise<"emailed" | "has_account"> {
    const body = new URLSearchParams({ grant_type: "client_credentials", client_id: "saqrih-invites", client_secret: this.secret });
    const { access_token } = (await (await this.call(`${this.issuer}/protocol/openid-connect/token`, { method: "POST", body })).json()) as { access_token: string };
    const headers = { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" };
    const find = async () =>
      ((await (await this.call(`${this.admin}/users?exact=true&email=${encodeURIComponent(email)}`, { headers })).json()) as KeycloakUser[])[0];

    let u = await find();
    if (!u) {
      await this.call(`${this.admin}/users`, { method: "POST", headers, body: JSON.stringify({ username: email, email, enabled: true, emailVerified: false }) });
      u = await find();
    }
    if (!u?.enabled) throw new Error("account disabled");
    if (u.emailVerified) return "has_account";
    // The emailed link proves the address, so nobody else can set this account's password.
    const actions = ["VERIFY_EMAIL", "UPDATE_PASSWORD", "UPDATE_PROFILE", ...(needsMfa ? ["CONFIGURE_TOTP"] : [])];
    await this.call(`${this.admin}/users/${u.id}/execute-actions-email?client_id=${encodeURIComponent(this.webClientId)}`, { method: "PUT", headers, body: JSON.stringify(actions) });
    return "emailed";
  }
}
