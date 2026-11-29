// Run only against an isolated local R2 emulator, never against a deployed bucket.
import { strict as assert } from "node:assert";
import { buildPublication, sha256, publish } from "../data-service/publish";
import { dataRequest, restoreState } from "../data-service/restore";
import { fixture } from "./fixtures/mcp";
import { writeSnapshot, mergeHistory } from "../shared/browser-snapshot";
import { writeFile, mkdir } from "node:fs/promises";
import type { Snapshot } from "../shared/catalog";
const root = process.env.DATA_API_URL;
if (!root || !/^http:\/\/(127\.0\.0\.1|localhost):8793$/.test(root))
  throw new Error("Use isolated local R2 on port 8793");
const now = Date.now() - 180_000;
function snapshot(at: number) {
  const s = fixture();
  s.generatedAt = new Date(at).toISOString();
  return s;
}
async function stage(s: Snapshot, parent: Snapshot | null, omit?: string) {
  const payload = await buildPublication(s, parent);
  for (const part of ["state", "archive", "bundle", "manifest"] as const) {
    if (part === omit) continue;
    const body = payload[part];
    const response = await dataRequest(
      `/admin/revisions/${encodeURIComponent(s.generatedAt)}/${part}`,
      {
        method: "PUT",
        headers: {
          "Content-Length": String(body.length),
          "X-Content-SHA256": sha256(body),
        },
        body: new Uint8Array(body),
      }
    );
    assert.equal(response.status, 204, `stage ${part}`);
  }
  return payload;
}
async function commit(s: Snapshot) {
  return dataRequest("/admin/commit", {
    method: "POST",
    body: JSON.stringify({ revision: s.generatedAt }),
  });
}
async function current() {
  return (await fetch(`${root}/revision.json`)).json() as Promise<{
    generatedAt: string;
  }>;
}
assert.equal((await fetch(`${root}/admin/current`)).status, 401);
const first = snapshot(now);
await stage(first, null);
assert.equal((await commit(first)).status, 204);
assert.equal((await commit(first)).status, 204, "commit retry is idempotent");
assert.deepEqual(JSON.parse(JSON.stringify(await restoreState())), first);
const partial = snapshot(now + 30_000);
await stage(partial, first, "bundle");
assert.equal(
  (await commit(partial)).status,
  409,
  "partial upload cannot advance pointer"
);
assert.equal((await current()).generatedAt, first.generatedAt);
const bad = Buffer.from("corrupt");
assert.notEqual(
  (
    await dataRequest(
      `/admin/revisions/${encodeURIComponent(partial.generatedAt)}/bundle`,
      {
        method: "PUT",
        headers: {
          "Content-Length": String(bad.length),
          "X-Content-SHA256": "0".repeat(64),
        },
        body: bad,
      }
    )
  ).status,
  204,
  "R2 verifies supplied checksum"
);
const second = snapshot(now + 60_000),
  competing = snapshot(now + 90_000);
await stage(second, first);
await stage(competing, first);
const statuses = await Promise.all([commit(second), commit(competing)]).then(
  rs => rs.map(r => r.status).sort()
);
assert.deepEqual(statuses, [204, 409], "only one concurrent publisher wins");
const selected =
  (await current()).generatedAt === second.generatedAt ? second : competing;
assert.deepEqual(JSON.parse(JSON.stringify(await restoreState())), selected);
assert.equal((await commit(first)).status, 409, "rollback rejected");
for (const s of [first, selected]) {
  const revision = encodeURIComponent(s.generatedAt);
  const c = (await (
    await fetch(`${root}/data/current.json?revision=${revision}`)
  ).json()) as Snapshot;
  const h = await (
    await fetch(`${root}/data/history.json?revision=${revision}`)
  ).json();
  assert.deepEqual(
    JSON.parse(JSON.stringify(mergeHistory(c, h))),
    s,
    "catalog and history from pinned generation round-trip"
  );
}
for (const path of [
  "/data/latest.json",
  "/data/archive.json",
  "/archive/a.json.gz",
])
  assert.equal((await fetch(`${root}${path}`)).status, 404);
assert.equal(
  (
    await fetch(
      `${root}/admin/state?revision=${encodeURIComponent(first.generatedAt)}`
    )
  ).status,
  401
);
await mkdir(".data", { recursive: true });
const file = ".data/storage-smoke-candidate.json";
const candidate = snapshot(now + 120_000);
await writeFile(file, writeSnapshot(candidate));
await writeFile(
  `${file}.parent.json`,
  JSON.stringify({
    snapshotAt: candidate.generatedAt,
    parent: first.generatedAt,
  })
);
await assert.rejects(publish(file), /Collector base changed/);
assert.equal((await current()).generatedAt, selected.generatedAt);
await writeFile(
  `${file}.parent.json`,
  JSON.stringify({
    snapshotAt: candidate.generatedAt,
    parent: selected.generatedAt,
  })
);
await publish(file);
assert.deepEqual(JSON.parse(JSON.stringify(await restoreState())), candidate);
// Exercise the real scheduled cleanup: expire a redundant orphan, retain its archive.
const expired = new Date(now - 3 * 86400_000).toISOString();
async function uploadExpired(part: string, body: Buffer) {
  return dataRequest(
    `/admin/revisions/${encodeURIComponent(expired)}/${part}`,
    {
      method: "PUT",
      headers: {
        "Content-Length": String(body.length),
        "X-Content-SHA256": sha256(body),
      },
      body: new Uint8Array(body),
    }
  );
}
for (const part of ["state", "archive"])
  assert.equal((await uploadExpired(part, Buffer.from("old"))).status, 204);
const cleanup = await fetch(`${root}/cdn-cgi/local/scheduled`);
assert.equal(cleanup.status, 200, "native scheduled cleanup succeeds");
assert.equal((await current()).generatedAt, candidate.generatedAt);
assert.equal(
  (await uploadExpired("state", Buffer.from("new"))).status,
  204,
  "expired redundant state was removed"
);
assert.equal(
  (await uploadExpired("archive", Buffer.from("new"))).status,
  409,
  "accumulated archive was retained"
);
console.log(
  "PASS: native local R2 checksums, restoration, private routes, partial upload, idempotency, rollback, concurrent commit pinned history, collection parent and archive-preserving cleanup"
);
