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
import { collect } from "./collect";
import { parseRunpod, type Source } from "./providers";
import runpodFixture from "./fixtures/runpod.json";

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

it("isolates a provider refused directly and by the proxy while retaining its last verified price", async () => {
  const at = "2026-11-05T12:00:00.000Z";
  const later = "2026-11-05T13:00:00.000Z";
  const baseOffer = parseRunpod(runpodFixture, at)[0];
  const blockedOffer = {
    ...baseOffer,
    offerId: "blocked:gpu",
    providerId: "blocked",
    providerName: "Blocked provider",
  };
  const healthy: Source = {
    id: "runpod",
    name: "RunPod",
    configured: true,
    connected: true,
    fetch: async time => ({ offers: [{ ...baseOffer, observedAt: time }] }),
  };
  const initial: Source = {
    id: "blocked",
    name: "Blocked provider",
    configured: true,
    connected: true,
    fetch: async () => ({ offers: [blockedOffer] }),
  };
  const previous = await collect(null, [initial, healthy], at);
  vi.stubEnv("COLLECTOR_PROXY_URL", "http://example.invalid:8080");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(html(406)));
  mocked.proxiedFetch.mockResolvedValueOnce(html(406));
  const blocked: Source = {
    ...initial,
    fetch: async () => {
      await fetchPublicText(
        "https://example.test",
        "text/html",
        {},
        1000,
        true
      );
      throw new Error("unexpected success");
    },
  };
  const result = await collect(previous, [blocked, healthy], later);
  expect(result.sources.find(s => s.id === "blocked")).toMatchObject({
    status: "error",
    checkedAt: later,
    lastSuccessAt: at,
  });
  expect(result.offers.find(o => o.providerId === "blocked")).toEqual(
    blockedOffer
  );
  expect(result.sources.find(s => s.id === "runpod")).toMatchObject({
    status: "ok",
    lastSuccessAt: later,
  });
  expect(result.offers.find(o => o.providerId === "runpod")?.observedAt).toBe(
    later
  );
  expect(result.history.filter(h => h.providerId === "blocked")).toHaveLength(
    1
  );
  expect(mocked.proxiedFetch).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).not.toContain("example.invalid");
});
