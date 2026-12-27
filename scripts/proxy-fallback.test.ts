import { afterEach, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ proxiedFetch: vi.fn(), agent: vi.fn() }));
vi.mock("undici", () => ({
  ProxyAgent: class {
    constructor(url: string) {
      mocked.agent(url);
    }
  },
  fetch: mocked.proxiedFetch,
}));
import { fetchPublicText } from "./http";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const html = (status: number) =>
  new Response("page", { status, headers: { "Content-Type": "text/html" } });

it("uses a direct request when a pricing page succeeds", async () => {
  vi.stubEnv("COLLECTOR_PROXY_URL", "http://example.invalid:8080");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(html(200)));
  expect(
    await fetchPublicText("https://example.test", "text/html", {}, 1000, true)
  ).toBe("page");
  expect(mocked.proxiedFetch).not.toHaveBeenCalled();
});
it.each([403, 406])(
  "retries a refused page once using the proxy (%i)",
  async status => {
    vi.stubEnv("COLLECTOR_PROXY_URL", "http://example.invalid:8080");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(html(status)));
    mocked.proxiedFetch.mockResolvedValueOnce(html(200));
    expect(
      await fetchPublicText("https://example.test", "text/html", {}, 1000, true)
    ).toBe("page");
    expect(mocked.proxiedFetch).toHaveBeenCalledTimes(1);
  }
);
it.each([429, 500, 503])(
  "does not proxy rate limits or server failures (%i)",
  async status => {
    vi.stubEnv("COLLECTOR_PROXY_URL", "http://example.invalid:8080");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(html(status)));
    await expect(
      fetchPublicText("https://example.test", "text/html", {}, 1000, true)
    ).rejects.toThrow();
    expect(mocked.proxiedFetch).not.toHaveBeenCalled();
  }
);
it("does not proxy API requests even when access is refused", async () => {
  vi.stubEnv("COLLECTOR_PROXY_URL", "http://example.invalid:8080");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(html(403)));
  await expect(
    fetchPublicText("https://example.test", "application/json")
  ).rejects.toThrow();
  expect(mocked.proxiedFetch).not.toHaveBeenCalled();
});
