import { test } from "node:test";
import assert from "node:assert/strict";
import { checkServices } from "./service-health.mjs";

const now = Date.parse("2026-12-21T23:00:00Z");
const current = "2026-12-21T22:30:00Z";
function fixture({
  page = '<div id="root"></div>',
  revision = current,
  mcp = current,
  error = false,
  registrationError = "invalid_client_metadata",
} = {}) {
  return async url => {
    if (url.includes("github.io")) return new Response(page);
    if (url.includes("revision.json"))
      return Response.json({ generatedAt: revision });
    if (url.includes("oauth-authorization-server"))
      return Response.json({
        issuer: "https://compute-intelligence-mcp.allanw-mk.workers.dev",
        registration_endpoint:
          "https://compute-intelligence-mcp.allanw-mk.workers.dev/register",
        authorization_endpoint:
          "https://compute-intelligence-mcp.allanw-mk.workers.dev/authorize",
        token_endpoint:
          "https://compute-intelligence-mcp.allanw-mk.workers.dev/token",
        code_challenge_methods_supported: ["S256"],
      });
    if (url.endsWith("/register"))
      return Response.json({ error: registrationError }, { status: 400 });
    const result = error
      ? { isError: true }
      : {
          structuredContent: {
            snapshotAt: mcp,
            dataMode: "published-snapshot",
            total: 1,
            offers: [{}],
          },
        };
    return new Response(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\n\n`,
      { headers: { "content-type": "text/event-stream" } }
    );
  };
}
test("accepts a working site, data service and MCP search", async () => {
  assert.equal((await checkServices(fixture(), now)).gpuListings, 1);
});
test("detects a successful HTTP response containing an MCP tool error", async () => {
  await assert.rejects(
    checkServices(fixture({ error: true }), now),
    /MCP price search/
  );
});
test("detects an outdated publication", async () => {
  await assert.rejects(
    checkServices(fixture({ revision: "2026-12-21T20:00:00Z" }), now),
    /over two hours/
  );
});
test("detects an MCP feed lagging the latest publication", async () => {
  await assert.rejects(
    checkServices(
      fixture({
        revision: "2026-12-21T22:59:00Z",
        mcp: "2026-12-21T21:20:00Z",
      }),
      now
    ),
    /90 minutes behind/
  );
});
test("detects a broken site shell", async () => {
  await assert.rejects(
    checkServices(fixture({ page: "error" }), now),
    /application shell/
  );
});
test("detects the previous OAuth registration placeholder", async () => {
  await assert.rejects(
    checkServices(
      fixture({ registrationError: "unsupported_grant_type" }),
      now
    ),
    /registration is unavailable/
  );
});
