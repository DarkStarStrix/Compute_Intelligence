import { afterEach, expect, it, vi } from "vitest";
import { fixture, now } from "./fixtures/mcp";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});
it("polls only the revision for unchanged data and expires old stock without downloading the catalog again", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const snapshot = fixture();
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(snapshot));
  vi.stubGlobal("fetch", fetcher);
  const catalog = await import("../client/src/lib/catalog");
  const data = await import("../client/src/lib/data");
  await catalog.loadCatalog();
  expect(data.OFFERS.find(o => o.offerId === "node")?.availability).toBe(
    "available"
  );
  vi.setSystemTime(now + 3 * 3600_000);
  fetcher.mockResolvedValueOnce(
    Response.json({ generatedAt: snapshot.generatedAt, cadenceSeconds: 3600 })
  );
  await catalog.loadCatalog(true);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1][0]).toContain("revision.json");
  expect(data.OFFERS.find(o => o.offerId === "node")).toMatchObject({
    retained: true,
    availability: "unknown",
  });
  expect(catalog.catalog.generatedAt).toBe(snapshot.generatedAt);
});
it("loads a new generation after the revision changes and keeps the old one after a failed check", async () => {
  const old = fixture(),
    next = structuredClone(old);
  next.generatedAt = "2026-11-26T21:00:00.000Z";
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(old))
    .mockResolvedValueOnce(Response.json({ generatedAt: next.generatedAt }))
    .mockResolvedValueOnce(Response.json(next));
  vi.stubGlobal("fetch", fetcher);
  const catalog = await import("../client/src/lib/catalog");
  await catalog.loadCatalog();
  await catalog.loadCatalog(true);
  expect(catalog.catalog.generatedAt).toBe(next.generatedAt);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(catalog.loadCatalog(true)).rejects.toThrow();
  expect(catalog.catalog.generatedAt).toBe(next.generatedAt);
});
