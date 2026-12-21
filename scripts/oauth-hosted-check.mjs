import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

const base =
  process.env.MCP_TEST_URL ??
  "https://compute-intelligence-mcp-dev.allanw-mk.workers.dev";
assert.ok(
  [
    "https://compute-intelligence-mcp-dev.allanw-mk.workers.dev",
    "https://compute-intelligence-mcp.allanw-mk.workers.dev",
  ].includes(base),
  "recognized MCP test endpoint"
);
const redirect = "http://127.0.0.1:9999/callback";
const call = (path, init = {}) =>
  fetch(base + path, { redirect: "manual", ...init });
const random = () => randomBytes(40).toString("base64url");
const json = value => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(value),
});
const form = (value, cookie) => ({
  method: "POST",
  headers: {
    "Content-Type": "application/x-www-form-urlencoded",
    ...(cookie ? { Cookie: cookie } : {}),
  },
  body: new URLSearchParams(value),
});

const registration = await call(
  "/register",
  json({
    client_name: "Development verification",
    redirect_uris: [redirect],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  })
);
assert.equal(registration.status, 201, "client registration");
const { client_id } = await registration.json();
const verifier = random();
const state = random();
const params = new URLSearchParams({
  client_id,
  redirect_uri: redirect,
  response_type: "code",
  scope: "mcp",
  state,
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  code_challenge_method: "S256",
});
const consent = await call(`/authorize?${params}`);
assert.equal(consent.status, 200, "consent page");
const page = await consent.text();
const handle = page.match(/name="handle" value="([^"]+)"/)?.[1];
assert.ok(handle && page.includes("public, read-only"), "consent content");
const cookie = consent.headers.get("set-cookie")?.split(";")[0];
assert.ok(cookie, "consent cookie");
assert.equal(
  (await call("/authorize", form({ handle, decision: "approve" }))).status,
  400,
  "missing consent cookie"
);
const approved = await call(
  "/authorize",
  form({ handle, decision: "approve" }, cookie)
);
assert.equal(approved.status, 302, "consent approval");
const result = new URL(approved.headers.get("location"));
assert.equal(result.searchParams.get("state"), state, "state returned");
assert.equal(
  (await call("/authorize", form({ handle, decision: "approve" }, cookie)))
    .status,
  400,
  "consent replay"
);
const code = result.searchParams.get("code");
assert.ok(code, "authorization code");
const exchange = () =>
  call(
    "/token",
    form({
      client_id,
      grant_type: "authorization_code",
      redirect_uri: redirect,
      code,
      code_verifier: verifier,
    })
  );
const tokenResponse = await exchange();
assert.equal(tokenResponse.status, 200, "code exchange");
const tokens = await tokenResponse.json();
assert.ok(
  tokens.access_token && !tokens.refresh_token,
  "short-lived token without refresh"
);
const rpc = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "search_compute", arguments: { kind: "gpu", limit: 1 } },
};
const search = async token => {
  const init = json(rpc);
  init.headers.Accept = "application/json, text/event-stream";
  if (token) init.headers.Authorization = `Bearer ${token}`;
  return call("/mcp", init);
};
for (const token of [null, tokens.access_token]) {
  const response = await search(token);
  assert.equal(response.status, 200, "MCP response");
  const text = await response.text();
  assert.ok(
    text.includes("snapshotAt") && !text.includes('"isError":true'),
    "MCP price search"
  );
}
assert.equal((await search("invalid")).status, 401, "invalid token");
assert.equal((await exchange()).status, 400, "authorization-code replay");
const nextVerifier = random();
const nextParams = new URLSearchParams({
  client_id,
  redirect_uri: redirect,
  response_type: "code",
  scope: "mcp",
  state: random(),
  code_challenge: createHash("sha256").update(nextVerifier).digest("base64url"),
  code_challenge_method: "S256",
});
const nextConsent = await call(`/authorize?${nextParams}`);
assert.equal(nextConsent.status, 200);
const nextHandle = (await nextConsent.text()).match(
  /name="handle" value="([^"]+)"/
)?.[1];
const nextCookie = nextConsent.headers.get("set-cookie")?.split(";")[0];
const decisions = await Promise.all(
  [0, 1].map(() =>
    call(
      "/authorize",
      form({ handle: nextHandle, decision: "approve" }, nextCookie)
    )
  )
);
assert.deepEqual(
  decisions.map(r => r.status).sort(),
  [302, 400],
  "concurrent consent replay"
);
const nextApproved = decisions.find(r => r.status === 302);
const nextCode = new URL(nextApproved.headers.get("location")).searchParams.get(
  "code"
);
const raced = await Promise.all(
  [0, 1].map(() =>
    call(
      "/token",
      form({
        client_id,
        grant_type: "authorization_code",
        redirect_uri: redirect,
        code: nextCode,
        code_verifier: nextVerifier,
      })
    )
  )
);
assert.deepEqual(
  raced.map(r => r.status).sort(),
  [200, 400],
  "concurrent authorization-code replay"
);
const winner = await raced.find(r => r.status === 200).json();
const winnerResponse = await search(winner.access_token);
assert.equal(winnerResponse.status, 200, "winning concurrent token works");
assert.ok(
  (await winnerResponse.text()).includes("snapshotAt"),
  "winning token returns prices"
);
const noScopeVerifier = random();
const noScope = new URLSearchParams({
  client_id,
  redirect_uri: redirect,
  response_type: "code",
  state: random(),
  code_challenge: createHash("sha256")
    .update(noScopeVerifier)
    .digest("base64url"),
  code_challenge_method: "S256",
});
const noScopeConsent = await call(`/authorize?${noScope}`);
assert.equal(noScopeConsent.status, 200);
const noScopeHandle = (await noScopeConsent.text()).match(
  /name="handle" value="([^"]+)"/
)?.[1];
const noScopeCookie = noScopeConsent.headers.get("set-cookie")?.split(";")[0];
const noScopeApproval = await call(
  "/authorize",
  form({ handle: noScopeHandle, decision: "approve" }, noScopeCookie)
);
assert.equal(noScopeApproval.status, 302);
const noScopeCode = new URL(
  noScopeApproval.headers.get("location")
).searchParams.get("code");
const noScopeToken = await call(
  "/token",
  form({
    client_id,
    grant_type: "authorization_code",
    redirect_uri: redirect,
    code: noScopeCode,
    code_verifier: noScopeVerifier,
  })
);
assert.equal(noScopeToken.status, 200);
assert.equal(
  (await search((await noScopeToken.json()).access_token)).status,
  200,
  "default public scope works"
);
console.log(
  "OAuth: registration, consent, token exchange, anonymous and authenticated price searches, invalid token, CSRF and replay checks passed"
);
