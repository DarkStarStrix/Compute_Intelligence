import { describe, expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import { buildPublication } from "../data-service/publish";
import { manifestSchema } from "../data-service/contracts";
import worker, { type DataEnv } from "../data-service/worker";
import { fixture } from "./fixtures/mcp";
import {
  mergeHistory,
  overviewSnapshot,
  readSnapshot,
} from "../shared/browser-snapshot";

const unpack = (bytes: Uint8Array) =>
  JSON.parse(gunzipSync(bytes).toString("utf8"));
describe("private storage derivations", () => {
  it("round-trips every observation, full precision and provenance while publishing compatible views", async () => {
    const source = fixture();
    const payload = await buildPublication(source, null, {
      "source.html": "<p>public evidence</p>",
    });
    expect(readSnapshot(unpack(payload.state))).toEqual(source);
    expect(
      readSnapshot(JSON.parse(unpack(payload.archive).checkpoint))
    ).toEqual(source);
    const manifest = manifestSchema.parse(
      JSON.parse(payload.manifest.toString())
    );
    function file(name: string) {
      const item = manifest.files[name];
      return unpack(
        payload.bundle.subarray(item.offset, item.offset + item.bytes)
      );
    }
    expect(file("current.json")).toEqual(overviewSnapshot(source));
    expect(mergeHistory(file("current.json"), file("history.json"))).toEqual(
      source
    );
    expect(file("mcp/catalog.json").offers).toEqual(source.offers);
    expect(
      Object.keys(manifest.files).some(name =>
        /latest|archive|state/.test(name)
      )
    ).toBe(false);
  });
  it("archives new and corrected observations without duplicating unchanged history", async () => {
    const old = fixture(),
      next = structuredClone(old);
    next.generatedAt = "2026-11-26T21:00:00.000Z";
    next.history[0].pricePerGpuHr += 0.000001;
    next.history.push({ ...next.history[0], observedAt: next.generatedAt });
    const archive = unpack((await buildPublication(next, old)).archive);
    expect(archive.parent).toBe(old.generatedAt);
    expect(archive.history).toEqual([next.history[0], next.history.at(-1)]);
    expect(archive.checkpoint).toBeUndefined();
  });
  it("rejects private paths and ranges beyond or overlapping the stored bundle", async () => {
    const payload = await buildPublication(fixture(), null);
    const manifest = JSON.parse(payload.manifest.toString());
    expect(() =>
      manifestSchema.parse({
        ...manifest,
        files: {
          ...manifest.files,
          "archive.json": manifest.files["current.json"],
        },
      })
    ).toThrow();
    manifest.files["current.json"].offset = 1;
    expect(() => manifestSchema.parse(manifest)).toThrow(
      "Invalid bundle range"
    );
  });
});

it("rejects anonymous archive access and publishing before accessing storage", async () => {
  const env: DataEnv = {
    DATA: undefined!,
    ALLOWED_ORIGINS: "http://127.0.0.1:5177",
    IP_LIMIT: { limit: async () => ({ success: true }) },
    PUBLISH_TOKEN: "a".repeat(64),
  };
  for (const path of [
    "/data/latest.json",
    "/data/state",
    "/archive/a.json.gz",
    "/revisions/a/state",
  ])
    expect(
      (await worker.fetch(new Request(`http://localhost${path}`), env)).status
    ).toBe(404);
  expect(
    (await worker.fetch(new Request("http://localhost/admin/current"), env))
      .status
  ).toBe(401);
  expect(
    (
      await worker.fetch(
        new Request("http://localhost/data/current.json", {
          headers: { Origin: "https://evil.example" },
        }),
        env
      )
    ).status
  ).toBe(403);
});

it("protects current/previous generations during cleanup even after a collection outage", async () => {
  const { pruneRevisions } = await import("../data-service/worker");
  const payload = await buildPublication(fixture(), null);
  const manifest = manifestSchema.parse(
    JSON.parse(payload.manifest.toString())
  );
  manifest.parent = "2026-11-26T19:00:00.000Z";
  const removed: string[][] = [];
  const env: DataEnv = {
    DATA: {
      get: async () => ({
        size: payload.manifest.length,
        json: async () => manifest,
      }),
      list: async () => ({
        truncated: false,
        objects: [
          { key: `revisions/${manifest.generatedAt}/state` },
          { key: `revisions/${manifest.parent}/bundle` },
          { key: "revisions/2026-11-25T20:00:00.000Z/state" },
        ],
      }),
      delete: async (keys: string[]) => {
        removed.push(keys);
      },
    } as unknown as DataEnv["DATA"],
    ALLOWED_ORIGINS: "",
    IP_LIMIT: { limit: async () => ({ success: true }) },
  };
  expect(
    await pruneRevisions(env, Date.parse("2026-12-01T20:00:00.000Z"))
  ).toBe(1);
  expect(removed).toEqual([["revisions/2026-11-25T20:00:00.000Z/state"]]);
});

it("archives only current evidence and rejects an HTML/checksum mismatch", async () => {
  const { readEvidence, sha256 } = await import("../data-service/publish");
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "compute-evidence-"));
  try {
    const metadata = {
      sourceUrl: "https://alpha.example/pricing",
      retrievedAt: "2026-11-29T17:00:00.000Z",
      contentSha256: sha256(Buffer.from("verified")),
      parserVersion: "alpha-1",
    };
    await writeFile(`${directory}/alpha.json`, JSON.stringify(metadata));
    await writeFile(`${directory}/alpha.html`, "verified");
    expect(await readEvidence("2026-11-29T18:00:00.000Z", directory)).toEqual(
      {}
    );
    expect(
      Object.keys(await readEvidence(metadata.retrievedAt, directory))
    ).toHaveLength(2);
    await writeFile(`${directory}/alpha.html`, "changed");
    await expect(readEvidence(metadata.retrievedAt, directory)).rejects.toThrow(
      "checksum mismatch"
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});

it("retains current public API captures but excludes leftovers from an older run", async () => {
  const { readEvidence } = await import("../data-service/publish");
  const { mkdtemp, writeFile, utimes, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "compute-api-evidence-"));
  try {
    const at = "2026-11-29T17:00:00.000Z",
      path = `${dir}/public-api.json`;
    await writeFile(path, JSON.stringify({ prices: [1, 2, 3] }));
    const old = new Date("2026-11-29T16:00:00.000Z");
    await utimes(path, old, old);
    expect(await readEvidence(at, dir)).toEqual({});
    const current = new Date(at);
    await utimes(path, current, current);
    expect(await readEvidence(at, dir)).toEqual({
      "public-api.json": JSON.stringify({ prices: [1, 2, 3] }),
    });
    await writeFile(path, "invalid public JSON");
    await utimes(path, current, current);
    expect(await readEvidence(at, dir)).toEqual({
      "public-api.json": "invalid public JSON",
    });
  } finally {
    await rm(dir, { recursive: true });
  }
});
