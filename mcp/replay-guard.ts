import type {
  DurableObjectNamespace,
  DurableObjectState,
} from "@cloudflare/workers-types";

// One object per opaque transaction. The database never contains the credential.
export class OAuthReplayGuard {
  constructor(private readonly state: DurableObjectState) {
    state.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS claims (id INTEGER PRIMARY KEY)"
    );
  }

  async fetch(): Promise<Response> {
    // A marker outlives the provider's ten-minute authorization-code/consent TTL.
    // Schedule cleanup first: an interruption may fail a request, never remove its marker early.
    if (!(await this.state.storage.getAlarm()))
      await this.state.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1000);
    const inserted =
      this.state.storage.sql
        .exec("INSERT OR IGNORE INTO claims (id) VALUES (1) RETURNING id")
        .toArray().length === 1;
    return new Response(null, { status: inserted ? 204 : 409 });
  }

  async alarm(): Promise<void> {
    await this.state.storage.deleteAll();
  }
}

export async function claimOnce(
  namespace: DurableObjectNamespace,
  kind: "code" | "consent",
  value: string
): Promise<boolean> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${kind}:${value}`)
  );
  const name = Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  const stub = namespace.get(namespace.idFromName(name));
  const result = await stub.fetch("https://replay-guard.invalid/claim", {
    method: "POST",
  });
  if (result.status !== 204 && result.status !== 409)
    throw new Error("Replay guard unavailable");
  return result.status === 204;
}
