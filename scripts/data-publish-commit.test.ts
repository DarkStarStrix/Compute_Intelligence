import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitAndVerify } from "../data-service/publish";

const revision = "2026-12-24T23:43:00.000Z";
const oldRevision = "2026-12-24T22:43:00.000Z";
const hash = "a".repeat(64);
const manifest = {
  version: 1,
  generatedAt: revision,
  parent: oldRevision,
  state: { bytes: 1, sha256: hash },
  archive: { bytes: 1, sha256: hash },
  bundle: { bytes: 3, sha256: hash },
  files: {
    "current.json": { offset: 0, bytes: 1, sha256: hash },
    "history.json": { offset: 1, bytes: 1, sha256: hash },
    "mcp/catalog.json": { offset: 2, bytes: 1, sha256: hash },
  },
};
const expected = Buffer.from(JSON.stringify(manifest));
const json = (body: unknown) => Response.json(body);

beforeEach(() => {
  vi.stubEnv("DATA_API_URL", "https://example.test");
  vi.stubEnv("DATA_PUBLISH_TOKEN", "test-token");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("publication commit verification", () => {
  it.each(["503", "network error", "success"])(
    "accepts the expected manifest after %s",
    async outcome => {
      const fetch = vi
        .fn()
        .mockImplementationOnce(() =>
          outcome === "network error"
            ? Promise.reject(new Error("lost response"))
            : Promise.resolve(
                new Response(null, { status: outcome === "503" ? 503 : 204 })
              )
        )
        .mockResolvedValueOnce(json(manifest));
      vi.stubGlobal("fetch", fetch);
      await expect(commitAndVerify(expected, revision)).resolves.toEqual(
        manifest
      );
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  );

  it("reports the actual current revision after a failed commit", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(json({ ...manifest, generatedAt: oldRevision }))
    );
    await expect(commitAndVerify(expected, revision)).rejects.toThrow(
      `HTTP 503); current publication is ${oldRevision}`
    );
  });

  it("does not claim success when the same revision has different contents", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(
          json({ ...manifest, state: { bytes: 1, sha256: "b".repeat(64) } })
        )
    );
    await expect(commitAndVerify(expected, revision)).rejects.toThrow(
      "manifest differs"
    );
  });

  it.each([503, 200])(
    "reports an unknown outcome when verification fails (%i)",
    async status => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockRejectedValueOnce(new Error("lost response"))
          .mockResolvedValueOnce(
            status === 503
              ? new Response(null, { status })
              : json({ invalid: true })
          )
      );
      await expect(commitAndVerify(expected, revision)).rejects.toThrow(
        "outcome unknown"
      );
    }
  );
});
