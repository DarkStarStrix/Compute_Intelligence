import type { R2Bucket, R2Object } from "@cloudflare/workers-types";
import { readBounded } from "../analytics/http";
import {
  archiveKey,
  key,
  manifestSchema,
  publicPath,
  revisionSchema,
  type Manifest,
} from "./contracts";

export interface DataEnv {
  DATA: R2Bucket;
  PUBLISH_TOKEN?: string;
  ALLOWED_ORIGINS: string;
  IP_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
}
const encoder = new TextEncoder();
async function authorized(request: Request, token?: string) {
  if (!token || token.length < 32) return false;
  const supplied = request.headers.get("Authorization") ?? "";
  if (supplied.length > 512) return false;
  const [a, b] = await Promise.all(
    [supplied, `Bearer ${token}`].map(value =>
      crypto.subtle.digest("SHA-256", encoder.encode(value))
    )
  );
  const av = new Uint8Array(a),
    bv = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < av.length; i++) diff |= av[i] ^ bv[i];
  return diff === 0;
}
function verified(
  object: R2Object | null,
  expected: { sha256: string; bytes: number }
) {
  return (
    object?.size === expected.bytes &&
    object.customMetadata?.sha256 === expected.sha256
  );
}
async function readManifest(env: DataEnv, objectKey: string) {
  const object = await env.DATA.get(objectKey);
  if (!object || object.size > 2_000_000) return null;
  return { object, manifest: manifestSchema.parse(await object.json()) };
}
async function admin(request: Request, env: DataEnv, url: URL) {
  if (!(await authorized(request, env.PUBLISH_TOKEN)))
    return new Response(null, { status: 401 });
  const upload =
    /^\/admin\/revisions\/([^/]+)\/(state|archive|bundle|manifest)$/.exec(
      url.pathname
    );
  if (upload && request.method === "PUT") {
    const revision = revisionSchema.parse(decodeURIComponent(upload[1]));
    const part = upload[2];
    const bytes = Number(request.headers.get("Content-Length"));
    const hash = request.headers.get("X-Content-SHA256") ?? "";
    if (
      !Number.isInteger(bytes) ||
      bytes <= 0 ||
      bytes > (part === "manifest" ? 2_000_000 : 90_000_000) ||
      !/^[a-f0-9]{64}$/.test(hash)
    )
      return new Response(null, { status: 400 });
    const objectKey =
      part === "archive" ? archiveKey(revision) : key(revision, part);
    const existing = await env.DATA.head(objectKey);
    if (existing)
      return new Response(null, {
        status: verified(existing, { bytes, sha256: hash }) ? 204 : 409,
      });
    const saved = await env.DATA.put(
      objectKey,
      request.body as Parameters<R2Bucket["put"]>[1],
      {
        onlyIf: { etagDoesNotMatch: "*" },
        sha256: hash,
        customMetadata: { sha256: hash },
      }
    );
    if (!saved) {
      const raced = await env.DATA.head(objectKey);
      return new Response(null, {
        status: verified(raced, { bytes, sha256: hash }) ? 204 : 409,
      });
    }
    return new Response(null, { status: 204 });
  }
  if (url.pathname === "/admin/commit" && request.method === "POST") {
    const { revision } = JSON.parse(await readBounded(request, 256)) as {
      revision: string;
    };
    revisionSchema.parse(revision);
    if (Date.parse(revision) > Date.now() + 60_000)
      return new Response(null, { status: 400 });
    const staged = await readManifest(env, key(revision, "manifest"));
    if (!staged || staged.manifest.generatedAt !== revision)
      return new Response(null, { status: 409 });
    const m = staged.manifest;
    const current = await readManifest(env, "current");
    // A publisher cannot race cleanup by committing an expired staged generation.
    // Initial migration may seed an older last-verified snapshot without relabeling its time.
    if (
      current &&
      current.manifest.generatedAt !== revision &&
      Date.parse(revision) < Date.now() - 86400_000
    )
      return new Response(null, { status: 409 });
    if (current?.manifest.generatedAt === revision) {
      return new Response(null, {
        status:
          current.object.customMetadata?.manifestHash ===
          staged.object.customMetadata?.sha256
            ? 204
            : 409,
      });
    }
    if (
      (current?.manifest.generatedAt ?? null) !== m.parent ||
      (current &&
        Date.parse(revision) <= Date.parse(current.manifest.generatedAt))
    )
      return new Response(null, { status: 409 });
    const objects = await Promise.all([
      env.DATA.head(key(revision, "state")),
      env.DATA.head(archiveKey(revision)),
      env.DATA.head(key(revision, "bundle")),
    ]);
    if (
      !objects.every((o, i) => verified(o, [m.state, m.archive, m.bundle][i]))
    )
      return new Response(null, { status: 409 });
    // Complete immutable generations remain readable while the latest pointer advances atomically.
    const json = JSON.stringify(m);
    await env.DATA.put(key(revision, "published"), json, {
      onlyIf: { etagDoesNotMatch: "*" },
    });
    const saved = await env.DATA.put("current", json, {
      onlyIf: current
        ? { etagMatches: current.object.etag }
        : { etagDoesNotMatch: "*" },
      customMetadata: { manifestHash: staged.object.customMetadata!.sha256 },
    });
    return new Response(null, { status: saved ? 204 : 409 });
  }
  if (request.method === "GET" && url.pathname === "/admin/current") {
    const current = await readManifest(env, "current");
    return current
      ? Response.json(current.manifest)
      : new Response(null, { status: 404 });
  }
  if (request.method === "GET" && url.pathname === "/admin/state") {
    const revision = revisionSchema.parse(url.searchParams.get("revision"));
    const published = await readManifest(env, key(revision, "published"));
    if (!published) return new Response(null, { status: 404 });
    const state = await env.DATA.get(key(revision, "state"));
    if (!verified(state, published.manifest.state) || !state)
      return new Response(null, { status: 503 });
    return new Response(state.body as ReadableStream, {
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Content-SHA256": published.manifest.state.sha256,
      },
    });
  }
  return new Response(null, { status: 404 });
}

export default {
  async scheduled(_controller: unknown, env: DataEnv) {
    const removed = await pruneRevisions(env);
    console.log(JSON.stringify({ event: "data_revision_cleanup", removed }));
  },
  async fetch(request: Request, env: DataEnv): Promise<Response> {
    const url = new URL(request.url);
    const headers = new Headers({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    const origin = request.headers.get("Origin");
    if (origin && !env.ALLOWED_ORIGINS.split(",").includes(origin))
      return new Response(null, { status: 403, headers });
    if (origin) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
    }
    try {
      if (url.pathname.startsWith("/admin/")) {
        const response = await admin(request, env, url);
        response.headers.set("Cache-Control", "no-store");
        response.headers.set("X-Content-Type-Options", "nosniff");
        return response;
      }
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method))
        return new Response(null, { status: 405, headers });
      if (request.method === "OPTIONS") {
        headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
        return new Response(null, { status: 204, headers });
      }
      if (
        !(await env.IP_LIMIT.limit({
          key: request.headers.get("CF-Connecting-IP") ?? "local",
        }).then(result => result.success))
      )
        return new Response(null, { status: 429, headers });
      if (url.pathname === "/health")
        return Response.json(
          { service: "compute-intelligence-data", cadenceSeconds: 3600 },
          { headers }
        );
      if (
        url.pathname !== "/revision.json" &&
        !publicPath.test(url.pathname.slice(6))
      )
        return new Response(null, { status: 404, headers });
      if (
        url.pathname !== "/revision.json" &&
        !url.pathname.startsWith("/data/")
      )
        return new Response(null, { status: 404, headers });
      const revision = url.searchParams.get("revision");
      if (revision) revisionSchema.parse(revision);
      const current = await readManifest(
        env,
        revision ? key(revision, "published") : "current"
      );
      if (!current) return new Response(null, { status: 503, headers });
      const m: Manifest = current.manifest;
      if (url.pathname === "/revision.json")
        return Response.json(
          { generatedAt: m.generatedAt, cadenceSeconds: 3600 },
          { headers }
        );
      const entry = m.files[url.pathname.slice(6)];
      if (!entry) return new Response(null, { status: 404, headers });
      headers.set("Content-Type", "application/json");
      headers.set("ETag", `"${entry.sha256}"`);
      headers.set("X-Data-Revision", m.generatedAt);
      headers.set(
        "Cache-Control",
        revision ? "public, max-age=86400, immutable" : "public, max-age=60"
      );
      if (request.headers.get("If-None-Match") === headers.get("ETag"))
        return new Response(null, { status: 304, headers });
      if (request.method === "HEAD") return new Response(null, { headers });
      const object = await env.DATA.get(key(m.generatedAt, "bundle"), {
        range: { offset: entry.offset, length: entry.bytes },
      });
      if (!object) return new Response(null, { status: 503, headers });
      // Serve the stored gzip bytes directly; do not decompress/recompress large chart files in a Worker.
      headers.set("Content-Encoding", "gzip");
      const init: ResponseInit & { encodeBody: "manual" } = {
        headers,
        encodeBody: "manual",
      };
      return new Response(object.body as ReadableStream, init);
    } catch {
      // No raw exception text, request URLs or credentials in public errors.
      return new Response(null, { status: 503, headers });
    }
  },
};

// Archive records are never pruned here. Only redundant serving/checkpoint generations expire.
export async function pruneRevisions(env: DataEnv, now = Date.now()) {
  const current = await readManifest(env, "current");
  if (!current)
    throw new Error("Refusing cleanup without a valid current manifest");
  const protectedRevisions = new Set([
    current.manifest.generatedAt,
    current.manifest.parent,
  ]);
  let cursor: string | undefined;
  let removed = 0;
  do {
    const page = await env.DATA.list({
      prefix: "revisions/",
      limit: 1000,
      cursor,
    });
    const obsolete = page.objects
      .filter(object => {
        const revision = object.key.split("/")[1];
        const parsed = revisionSchema.safeParse(revision);
        return (
          parsed.success &&
          !protectedRevisions.has(revision) &&
          Date.parse(revision) < now - 2 * 86400_000
        );
      })
      .map(object => object.key);
    if (obsolete.length) {
      await env.DATA.delete(obsolete);
      removed += obsolete.length;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return removed;
}
