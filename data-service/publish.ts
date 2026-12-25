import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { evidenceSchema, type Snapshot } from "../shared/catalog";
import {
  readSnapshot,
  writeSnapshot,
  overviewSnapshot,
  encodeHistory,
} from "../shared/browser-snapshot";
import { mcpSnapshotFiles } from "../shared/mcp-snapshot";
import { manifestSchema, type Manifest } from "./contracts";
import { dataRequest, restoreState } from "./restore";

export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const compressed = (value: unknown) =>
  gzipSync(typeof value === "string" ? value : JSON.stringify(value));
const identity = (point: { offerId: string; observedAt: string }) =>
  `${point.offerId}:${point.observedAt}`;

export async function buildPublication(
  snapshot: Snapshot,
  previous: Snapshot | null,
  evidence: Record<string, string> = {}
) {
  // Reuse the existing validation/serialization and derivation contracts.
  const state = compressed(writeSnapshot(snapshot));
  const historyIds = new Map(
    previous?.history.map(point => [identity(point), JSON.stringify(point)])
  );
  const poolIds = new Map(
    previous?.poolHistory?.map(p => [
      `${p.providerId}:${p.observedAt}`,
      JSON.stringify(p),
    ])
  );
  const { history, poolHistory, ...current } = snapshot;
  const archive = previous
    ? compressed({
        version: 1,
        generatedAt: snapshot.generatedAt,
        parent: previous.generatedAt,
        current,
        history: history.filter(
          point => historyIds.get(identity(point)) !== JSON.stringify(point)
        ),
        poolHistory:
          poolHistory?.filter(
            point =>
              poolIds.get(`${point.providerId}:${point.observedAt}`) !==
              JSON.stringify(point)
          ) ?? [],
        evidence,
      })
    : compressed({
        version: 1,
        generatedAt: snapshot.generatedAt,
        parent: null,
        checkpoint: writeSnapshot(snapshot),
        evidence,
      });
  const publicFiles = [
    {
      name: "current.json",
      content: JSON.stringify(overviewSnapshot(snapshot)),
    },
    { name: "history.json", content: JSON.stringify(encodeHistory(snapshot)) },
    ...(await mcpSnapshotFiles(snapshot)).map(file => ({
      ...file,
      name: `mcp/${file.name}`,
    })),
  ];
  const files: Manifest["files"] = {};
  const chunks: Buffer[] = [];
  let offset = 0;
  for (const file of publicFiles) {
    const content = compressed(file.content);
    files[file.name] = {
      offset,
      bytes: content.length,
      sha256: sha256(content),
    };
    chunks.push(content);
    offset += content.length;
  }
  const bundle = Buffer.concat(chunks);
  const describe = (value: Buffer) => ({
    bytes: value.length,
    sha256: sha256(value),
  });
  const manifest = manifestSchema.parse({
    version: 1,
    generatedAt: snapshot.generatedAt,
    parent: previous?.generatedAt ?? null,
    state: describe(state),
    archive: describe(archive),
    bundle: describe(bundle),
    files,
  });
  return {
    state,
    archive,
    bundle,
    manifest: Buffer.from(JSON.stringify(manifest)),
  };
}

// Archive only evidence captured for this collection, never leftover files from another run.
export async function readEvidence(
  at: string,
  directory = "work/provider-evidence"
) {
  const evidence: Record<string, string> = {};
  for (const name of await readdir(directory).catch(() => [])) {
    if (!/^[a-z0-9-]+\.json$/.test(name)) continue;
    const text = await readFile(`${directory}/${name}`, "utf8");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      /* Retain malformed public responses as failure evidence. */
    }
    const parsed = evidenceSchema.safeParse(value);
    if (!parsed.success) {
      // Public API captures have no HTML evidence envelope. Only retain files written by this run.
      if ((await stat(`${directory}/${name}`)).mtimeMs >= Date.parse(at))
        evidence[name] = text;
      continue;
    }
    const metadata = parsed.data;
    if (metadata.retrievedAt !== at) continue;
    const htmlName = name.replace(/\.json$/, ".html");
    const html = await readFile(`${directory}/${htmlName}`, "utf8");
    if (sha256(Buffer.from(html)) !== metadata.contentSha256)
      throw new Error("Source evidence checksum mismatch");
    evidence[name] = text;
    evidence[htmlName] = html;
  }
  return evidence;
}

export async function publish(file: string) {
  const snapshot = readSnapshot(JSON.parse(await readFile(file, "utf8")));
  const previous = await restoreState();
  if (previous) {
    const basis = JSON.parse(await readFile(`${file}.parent.json`, "utf8")) as {
      snapshotAt?: string;
      parent?: string;
    };
    if (
      basis.snapshotAt !== snapshot.generatedAt ||
      basis.parent !== previous.generatedAt
    )
      throw new Error(
        "Collector base changed; restore and recollect before publication"
      );
  }
  if (
    previous &&
    Date.parse(snapshot.generatedAt) <= Date.parse(previous.generatedAt)
  )
    throw new Error("Publication must advance the current revision");
  const evidence = await readEvidence(snapshot.generatedAt);
  const payload = await buildPublication(snapshot, previous, evidence);
  for (const part of ["state", "archive", "bundle", "manifest"] as const) {
    const body = payload[part];
    const response = await dataRequest(
      `/admin/revisions/${encodeURIComponent(snapshot.generatedAt)}/${part}`,
      {
        method: "PUT",
        headers: {
          "Content-Length": String(body.length),
          "X-Content-SHA256": sha256(body),
        },
        body: new Uint8Array(body),
      }
    );
    if (!response.ok)
      throw new Error(`Data staging failed (${part}, HTTP ${response.status})`);
    await response.body?.cancel();
  }
  const verified = await commitAndVerify(
    payload.manifest,
    snapshot.generatedAt
  );
  console.log(
    `Verified data publication ${snapshot.generatedAt}; ${Object.keys(verified.files).length} public views, private archive retained.`
  );
}

// A lost response or a 5xx can occur after the pointer was updated. Always
// inspect the current manifest before deciding whether the commit succeeded.
export async function commitAndVerify(manifest: Uint8Array, revision: string) {
  const expected = manifestSchema.parse(
    JSON.parse(Buffer.from(manifest).toString("utf8"))
  );
  let commitFailure: string | undefined;
  try {
    const response = await dataRequest("/admin/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision }),
    });
    if (!response.ok) commitFailure = `HTTP ${response.status}`;
    await response.body?.cancel();
  } catch {
    commitFailure = "request failed";
  }

  let current: Manifest;
  try {
    const response = await dataRequest("/admin/current");
    if (!response.ok) throw new Error("Current manifest unavailable");
    current = manifestSchema.parse(await response.json());
  } catch {
    throw new Error(
      `Data commit outcome unknown${commitFailure ? ` (${commitFailure})` : ""}; current publication could not be verified`
    );
  }
  if (current.generatedAt === revision && isDeepStrictEqual(current, expected))
    return current;
  if (current.generatedAt === revision)
    throw new Error(
      `Data commit ${commitFailure ? `failed (${commitFailure})` : "verification failed"}; current revision matches but its manifest differs`
    );
  throw new Error(
    `Data commit ${commitFailure ? `failed (${commitFailure})` : "verification failed"}; current publication is ${current.generatedAt}, expected ${revision}`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  publish(
    process.argv[2] ?? process.env.SNAPSHOT_FILE ?? ".data/latest.json"
  ).catch(error => {
    console.error(
      error instanceof Error ? error.message : "Data publication failed"
    );
    process.exitCode = 1;
  });
