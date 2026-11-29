import { createHash } from "node:crypto";
import { mkdir, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { manifestSchema } from "./contracts";
import { readSnapshot, writeSnapshot } from "../shared/browser-snapshot";

export function dataRequest(path: string, options: RequestInit = {}) {
  const base = process.env.DATA_API_URL;
  const token = process.env.DATA_PUBLISH_TOKEN;
  if (!base || !token)
    throw new Error("DATA_API_URL and DATA_PUBLISH_TOKEN are required");
  const url = new URL(base);
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(url.hostname)
    )
  )
    throw new Error("Data API requires HTTPS outside localhost");
  if (url.username || url.password || url.pathname !== "/")
    throw new Error("Data API must be an origin");
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${token}`);
  return fetch(new URL(path, url), {
    ...options,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
  });
}
export async function restoreState() {
  const response = await dataRequest("/admin/current");
  if (response.status === 404) return null;
  if (!response.ok)
    throw new Error(`Data manifest unavailable (HTTP ${response.status})`);
  const manifest = manifestSchema.parse(await response.json());
  const state = await dataRequest(
    `/admin/state?revision=${encodeURIComponent(manifest.generatedAt)}`
  );
  if (!state.ok)
    throw new Error(`Private state unavailable (HTTP ${state.status})`);
  const buffer = Buffer.from(await state.arrayBuffer());
  if (
    buffer.length !== manifest.state.bytes ||
    createHash("sha256").update(buffer).digest("hex") !== manifest.state.sha256
  )
    throw new Error("Private state checksum mismatch");
  const snapshot = readSnapshot(
    JSON.parse(gunzipSync(buffer).toString("utf8"))
  );
  if (snapshot.generatedAt !== manifest.generatedAt)
    throw new Error("Private state revision mismatch");
  return snapshot;
}
async function restore(file: string) {
  const snapshot = await restoreState();
  if (!snapshot)
    throw new Error("No private state; seed the dev store before collection");
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, writeSnapshot(snapshot));
  await rename(temp, file);
  console.log(`Restored verified collector state ${snapshot.generatedAt}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  restore(
    process.argv[2] ?? process.env.SNAPSHOT_FILE ?? ".data/latest.json"
  ).catch(() => {
    console.error("Could not restore verified private state");
    process.exitCode = 1;
  });
