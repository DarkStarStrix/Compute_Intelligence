import { pathToFileURL } from "node:url";

const site = "https://darkstarstrix.github.io/Compute_Intelligence/";
const data =
  "https://compute-intelligence-data.allanw-mk.workers.dev/revision.json";
const mcp = "https://compute-intelligence-mcp.allanw-mk.workers.dev/mcp";
const authOrigin = "https://compute-intelligence-mcp.allanw-mk.workers.dev";
const maxAge = 2 * 60 * 60 * 1000;

function timestamp(value, label, now) {
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time > now + 60_000 || now - time > maxAge)
    throw new Error(
      `${label} publication timestamp is invalid or over two hours old`
    );
  return time;
}

export async function checkServices(fetcher = fetch, now = Date.now()) {
  const get = async (url, options = {}) => {
    const res = await fetcher(url, {
      ...options,
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    if (!res.ok)
      throw new Error(`${new URL(url).host} returned HTTP ${res.status}`);
    return res;
  };
  const page = await get(site);
  if (!(await page.text()).includes('<div id="root">'))
    throw new Error("Site did not return the application shell");
  const revision = await (await get(data)).json();
  const latest = timestamp(revision.generatedAt, "Data", now);
  const response = await get(mcp, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "search_compute", arguments: { kind: "gpu", limit: 1 } },
    }),
  });
  const body = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("text/event-stream")
    ? body
        .split(/\r?\n/)
        .filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trim())
        .join("\n")
    : body;
  const message = JSON.parse(payload);
  const result = message.result;
  if (
    message.id !== 1 ||
    message.error ||
    result?.isError ||
    !result?.structuredContent
  )
    throw new Error("MCP price search returned an error or invalid response");
  const catalog = result.structuredContent;
  const published = timestamp(catalog.snapshotAt, "MCP", now);
  if (
    catalog.dataMode !== "published-snapshot" ||
    !Number.isInteger(catalog.total) ||
    catalog.total < 1 ||
    !Array.isArray(catalog.offers) ||
    !catalog.offers.length
  )
    throw new Error("MCP price search returned no usable catalog");
  if (latest - published > 90 * 60_000)
    throw new Error(
      "MCP catalog is more than 90 minutes behind the data service"
    );
  const metadata = await (
    await get(`${authOrigin}/.well-known/oauth-authorization-server`)
  ).json();
  if (
    metadata.issuer !== authOrigin ||
    metadata.registration_endpoint !== `${authOrigin}/register` ||
    metadata.authorization_endpoint !== `${authOrigin}/authorize` ||
    metadata.token_endpoint !== `${authOrigin}/token` ||
    !metadata.code_challenge_methods_supported?.includes("S256")
  )
    throw new Error(
      "OAuth discovery is missing the expected endpoints or PKCE support"
    );
  // Invalid metadata must be rejected before a client record is created. The former
  // placeholder returned unsupported_grant_type even for a registration request.
  const registration = await fetcher(`${authOrigin}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (
    registration.status !== 400 ||
    (await registration.json()).error !== "invalid_client_metadata"
  )
    throw new Error(
      "OAuth client registration is unavailable or returned an unexpected response"
    );
  return {
    dataSnapshot: revision.generatedAt,
    mcpSnapshot: catalog.snapshotAt,
    gpuListings: catalog.total,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  checkServices()
    .then(result => console.log(JSON.stringify(result)))
    .catch(error => {
      console.error(`Service health check failed: ${error.message}`);
      process.exitCode = 1;
    });
}
