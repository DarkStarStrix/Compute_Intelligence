import {
  AuthorizationError,
  OAuthAuthorizationServer,
} from "@cloudflare/workers-oauth-provider";
import type {
  DurableObjectNamespace,
  ExecutionContext,
  KVNamespace,
} from "@cloudflare/workers-types";
import { claimOnce } from "./replay-guard";

export type OAuthEnv = ComputeMcpEnv & {
  OAUTH_KV: KVNamespace;
  OAUTH_REPLAY: DurableObjectNamespace;
};

function server(origin: string) {
  return new OAuthAuthorizationServer<OAuthEnv>({
    issuer: origin,
    resources: [`${origin}/mcp`],
    defaultResource: `${origin}/mcp`,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    scopesSupported: ["mcp"],
    accessTokenTTL: 3600,
    refreshTokenTTL: 0,
    clientIdMetadataDocumentEnabled: true,
  });
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export async function oauthRoute(
  request: Request,
  env: OAuthEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const url = new URL(request.url);
  const oauthServer = server(url.origin);
  const oauth = oauthServer.getOAuthApi(env);
  if (url.pathname !== "/authorize") {
    let authorizationCode: string | null = null;
    if (
      url.pathname === "/token" &&
      request.method === "POST" &&
      request.headers
        .get("Content-Type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() === "application/x-www-form-urlencoded"
    ) {
      let body: FormData;
      try {
        body = await request.clone().formData();
      } catch {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      if (body.get("grant_type") === "authorization_code") {
        const code = body.get("code");
        if (typeof code === "string" && code) authorizationCode = code;
      }
    }
    const response = await oauthServer.fetch(request, env, ctx as never);
    if (authorizationCode && response.ok) {
      let first: boolean;
      try {
        first = await claimOnce(env.OAUTH_REPLAY, "code", authorizationCode);
      } catch {
        await response.body?.cancel();
        return Response.json(
          { error: "temporarily_unavailable" },
          { status: 503, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (!first) {
        await response.body?.cancel();
        return Response.json(
          {
            error: "invalid_grant",
            error_description: "Authorization code already used.",
          },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }
    }
    if (
      url.pathname !== "/.well-known/oauth-authorization-server" ||
      !response.ok
    )
      return response;
    const metadata = (await response.json()) as {
      grant_types_supported?: string[];
    };
    metadata.grant_types_supported = metadata.grant_types_supported?.filter(
      type => type !== "refresh_token"
    );
    const headers = new Headers(response.headers);
    headers.delete("Content-Length");
    return Response.json(metadata, { headers });
  }
  try {
    if (request.method === "GET") {
      const auth = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(auth);
      const consent = await oauth.beginConsent(auth);
      const name = escape(details.clientName);
      const host = escape(details.redirectHost);
      const client = details.clientDomain
        ? `App domain: ${escape(details.clientDomain)}`
        : "The app name is self-reported and has not been verified.";
      const warning = details.redirectIsLoopback
        ? "This sends access to an app on your computer. Continue only if you started this request."
        : "";
      consent.headers.set("Content-Type", "text/html; charset=utf-8");
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><title>Connect ${name}</title></head><body><h1>Connect ${name}?</h1><p>${client}</p><p>The response goes to ${host}. ${warning}</p><p>This permits access to public, read-only compute prices. No account is created, and the same data is available without a token.</p><form method="post"><input type="hidden" name="handle" value="${escape(consent.handle)}"><button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></form></body></html>`,
        { headers: consent.headers }
      );
    }
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const form = await request.formData();
    const handle = String(form.get("handle") ?? "");
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      if (!(await claimOnce(env.OAUTH_REPLAY, "consent", handle)))
        return new Response("This authorization has already been used.", {
          status: 400,
        });
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(request, handle);
    if (!(await claimOnce(env.OAUTH_REPLAY, "consent", handle)))
      return new Response("This authorization has already been used.", {
        status: 400,
      });
    const completed = await oauth.completeAuthorization({
      request: approved.request,
      userId: crypto.randomUUID(),
      metadata: {},
      scope: approved.request.scope.length ? approved.request.scope : ["mcp"],
      props: {},
    });
    approved.headers.set("Location", completed.redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.redirectTo) return Response.redirect(error.redirectTo, 302);
      return new Response("The authorization request is invalid or expired.", {
        status: 400,
      });
    }
    console.warn({ event: "oauth_request_failed" });
    return new Response("Authorization is unavailable.", { status: 503 });
  }
}

export async function validOAuthToken(
  request: Request,
  env: OAuthEnv
): Promise<boolean> {
  const auth = request.headers.get("Authorization");
  if (!auth) return true;
  const match = /^Bearer ([^\s]+)$/i.exec(auth);
  if (!match) return false;
  const origin = new URL(request.url).origin;
  const result = await server(origin).validateToken(
    `${origin}/mcp`,
    match[1],
    env
  );
  return !!result && result.scope.includes("mcp");
}
