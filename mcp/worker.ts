import { mcpDataUrl } from "../shared/project";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { ExecutionContext } from "@cloudflare/workers-types";
import { createServer } from "./server";
import { createPublishedData } from "./data";
import { readBounded } from "../analytics/http";
import type { OAuthEnv } from "./oauth";
export { OAuthReplayGuard } from "./replay-guard";

// A new SDK server per exchange prevents request or client state leaking between callers.
export function createWorker(
  data?: Parameters<typeof createServer>[0],
  dataRoot = mcpDataUrl
) {
  const handler = createMcpHandler(
    () => createServer(data ?? createPublishedData(fetch, dataRoot)),
    {
      legacy: "stateless",
      maxRequestBodySize: 16384,
      maxSubscriptions: 0,
    }
  );
  return {
    async fetch(
      request: Request,
      env: ComputeMcpEnv,
      _ctx?: ExecutionContext
    ): Promise<Response> {
      const url = new URL(request.url);
      const origin = request.headers.get("Origin");
      const allowed = env.ALLOWED_ORIGINS.split(",").map(x => x.trim());
      if (origin && origin !== url.origin && !allowed.includes(origin))
        return Response.json({ error: "Origin not allowed" }, { status: 403 });
      if (
        !env.ALLOWED_HOSTS.split(",")
          .map(x => x.trim())
          .includes(url.host)
      )
        return Response.json({ error: "Host not allowed" }, { status: 403 });
      const headers = new Headers({
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      });
      if (origin) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
      }
      if (url.pathname === "/health")
        return Response.json(
          {
            service: "compute-intelligence-mcp",
            environment: env.ENVIRONMENT,
            version: "0.3.0",
            readOnly: true,
            dataMode: "published-snapshot",
            dataSource: dataRoot,
          },
          { headers }
        );
      const oauthPaths = [
        "/authorize",
        "/token",
        "/register",
        "/.well-known/oauth-authorization-server",
      ];
      if (oauthPaths.includes(url.pathname)) {
        const ip = request.headers.get("CF-Connecting-IP") ?? "local";
        if (!(await env.IP_LIMIT.limit({ key: ip })).success)
          return new Response("Rate limit exceeded", { status: 429, headers });
        if (request.method === "POST") {
          try {
            await readBounded(request.clone(), 16384);
          } catch {
            return new Response("Request body too large or invalid", {
              status: 413,
              headers,
            });
          }
        }
        const { oauthRoute } = await import("./oauth");
        return oauthRoute(request, env as OAuthEnv, _ctx!);
      }
      if (
        [
          "/.well-known/oauth-protected-resource",
          "/.well-known/oauth-protected-resource/mcp",
          "/.well-known/openid-configuration/mcp",
        ].includes(url.pathname)
      )
        return Response.json(
          {
            resource: `${url.origin}/mcp`,
            authorization_servers: [url.origin],
            scopes_supported: ["mcp"],
            bearer_methods_supported: ["header"],
          },
          { headers }
        );
      if (
        [
          "/.well-known/oauth-authorization-server/mcp",
          "/.well-known/openid-configuration",
          "/mcp/.well-known/openid-configuration",
        ].includes(url.pathname)
      ) {
        const metadataUrl = new URL(
          "/.well-known/oauth-authorization-server",
          url.origin
        );
        const { oauthRoute } = await import("./oauth");
        return oauthRoute(
          new Request(metadataUrl, request),
          env as OAuthEnv,
          _ctx!
        );
      }
      if (url.pathname !== "/mcp")
        return new Response("Not found", { status: 404, headers });
      if (request.method === "OPTIONS") {
        headers.set(
          "Access-Control-Allow-Methods",
          "POST, GET, DELETE, OPTIONS"
        );
        headers.set(
          "Access-Control-Allow-Headers",
          "Content-Type, Accept, Authorization, MCP-Protocol-Version, MCP-Session-Id"
        );
        return new Response(null, { status: 204, headers });
      }
      const ip = request.headers.get("CF-Connecting-IP") ?? "local";
      if (!(await env.IP_LIMIT.limit({ key: ip })).success) {
        headers.set("Retry-After", "60");
        return new Response("Rate limit exceeded", { status: 429, headers });
      }
      const authorization = request.headers.get("Authorization");
      const shared = (env as ComputeMcpEnv & { MCP_BEARER_TOKEN?: string })
        .MCP_BEARER_TOKEN;
      let sharedMatch = false;
      if (authorization && shared && authorization.startsWith("Bearer ")) {
        const supplied = authorization.slice(7).trim();
        if (supplied.length === shared.length) {
          let difference = 0;
          for (let i = 0; i < shared.length; i++)
            difference |= supplied.charCodeAt(i) ^ shared.charCodeAt(i);
          sharedMatch = difference === 0;
        }
      }
      if (authorization && !sharedMatch) {
        try {
          const { validOAuthToken } = await import("./oauth");
          if (!(await validOAuthToken(request, env as OAuthEnv))) {
            headers.set(
              "WWW-Authenticate",
              `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp", error="invalid_token"`
            );
            return Response.json(
              { error: "Invalid bearer token" },
              { status: 401, headers }
            );
          }
        } catch {
          return Response.json(
            { error: "Token validation unavailable" },
            { status: 503, headers }
          );
        }
      }
      const started = Date.now();
      try {
        let parsedBody: unknown;
        if (request.method === "POST") {
          if (
            request.headers
              .get("Content-Type")
              ?.split(";")[0]
              .trim()
              .toLowerCase() !== "application/json"
          )
            return Response.json(
              { error: "Content-Type must be application/json" },
              { status: 415, headers }
            );
          try {
            parsedBody = JSON.parse(await readBounded(request, 16384));
          } catch (error) {
            const status =
              error instanceof Error && error.message === "size" ? 413 : 400;
            return Response.json(
              {
                error:
                  status === 413
                    ? "Request body too large"
                    : "Invalid JSON body",
              },
              { status, headers }
            );
          }
          // The legacy SDK accepts up to 100 messages per batch. One HTTP rate-limit
          // decision must never authorize that many concurrent catalog reads.
          if (Array.isArray(parsedBody))
            return Response.json(
              {
                jsonrpc: "2.0",
                id: null,
                error: {
                  code: -32600,
                  message:
                    "Batch requests are not supported; send one request per HTTP exchange.",
                },
              },
              { status: 400, headers }
            );
        }
        const response = await handler.fetch(
          request,
          request.method === "POST" ? { parsedBody } : undefined
        );
        const out = new Response(response.body, response);
        headers.forEach((v, k) => out.headers.set(k, v));
        console.log({
          event: "mcp_request",
          status: response.status,
          transportSetupMs: Date.now() - started,
        });
        return out;
      } catch {
        console.warn({ event: "mcp_request_failed" });
        return Response.json(
          { error: "MCP request failed" },
          { status: 500, headers }
        );
      }
    },
  };
}
export default {
  fetch(request: Request, env: ComputeMcpEnv, ctx: ExecutionContext) {
    return createWorker(undefined, `${env.DATA_API_URL}/data/mcp/`).fetch(
      request,
      env,
      ctx
    );
  },
};
