import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  snapshotSchema,
  offerSchema,
  type Snapshot,
  evidenceSchema,
  exclusionSchema,
  historySchema,
  computeListings,
  isCurrent,
  leaseRatesSchema,
} from "../shared/catalog";
import { measurePool } from "../shared/movement";
import { readSnapshot, writeSnapshot } from "../shared/browser-snapshot";
import { sources, type Source } from "./providers";
import { collectCompute } from "./compute-feeds";

export async function collect(
  previous: Snapshot | null,
  adapters: Source[],
  at = new Date().toISOString()
): Promise<Snapshot> {
  if (previous) snapshotSchema.parse(previous);
  const now = Date.parse(at);
  const next: Snapshot = {
    version: 1,
    generatedAt: at,
    sources: [],
    offers: [],
    history: [],
    poolHistory:
      previous?.poolHistory?.filter(
        p => Date.parse(p.observedAt) >= now - 7 * 86400_000
      ) ?? [],
  };
  const history =
    previous?.history.filter(
      h => Date.parse(h.observedAt) >= now - 7 * 86400_000
    ) ?? [];
  for (const source of adapters) {
    const old = previous?.sources.find(s => s.id === source.id);
    const status: Snapshot["sources"][number] = {
      id: source.id,
      name: source.name,
      checkedAt: at,
      lastSuccessAt: old?.lastSuccessAt ?? null,
      status: source.connected ? "not_configured" : "not_connected",
      evidence: old?.evidence,
      exclusions: old?.exclusions,
      leaseRates: old?.leaseRates,
      message: source.connected
        ? "Collector credentials not configured"
        : "No verified collector connected",
    };
    let offers = previous?.offers.filter(o => o.providerId === source.id) ?? [];
    if (source.connected && source.configured) {
      try {
        const received = await source.fetch(at);
        const checked = received.offers.map(o => offerSchema.parse(o));
        const evidence = received.evidence
          ? evidenceSchema.parse(received.evidence)
          : undefined;
        if (evidence && evidence.retrievedAt !== at)
          throw new Error("Source retrieval time mismatch");
        const leaseRates = received.leaseRates
          ? leaseRatesSchema.parse(received.leaseRates)
          : undefined;
        if (leaseRates && !evidence)
          throw new Error("Lease source evidence is missing");
        const exclusions = (received.exclusions ?? []).map(row =>
          exclusionSchema.parse(row)
        );
        if (
          checked.some(
            o =>
              o.dataSource === "pricing_page" &&
              (!evidence ||
                evidence.contentSha256 !== o.sourceSha256 ||
                evidence.sourceUrl !== o.sourceUrl)
          )
        )
          throw new Error("Source evidence mismatch");
        if (
          checked.some(
            o => o.providerId !== source.id || o.observedAt !== at
          ) ||
          new Set(checked.map(o => o.offerId)).size !== checked.length
        )
          throw new Error("Source identity mismatch");
        const imported = (received.history ?? []).map(h =>
          historySchema.parse(h)
        );
        if (
          imported.some(
            h =>
              h.providerId !== source.id ||
              !checked.some(
                o =>
                  o.offerId === h.offerId &&
                  o.gpuModelId === h.gpuModelId &&
                  o.billingModel === h.billingModel
              ) ||
              Date.parse(h.observedAt) > now ||
              Date.parse(h.observedAt) < now - 7 * 86400_000 ||
              h.historyOrigin !== "provider_hourly_last"
          )
        )
          throw new Error("Imported history contract mismatch");
        const baseline =
          old?.lastSuccessAt !== null && old?.lastSuccessAt !== undefined;
        if (checked.length || offers.length || !leaseRates) {
          if (
            baseline &&
            !next.poolHistory!.some(p => p.providerId === source.id)
          )
            next.poolHistory!.push(
              measurePool(source.id, [], offers, old!.lastSuccessAt!, false)
            );
          next.poolHistory!.push(
            measurePool(source.id, offers, checked, at, baseline)
          );
        }
        history.push(...imported);
        // Replace the whole provider catalog on success, including an authoritative empty response.
        offers = checked;
        status.status = "ok";
        status.lastSuccessAt = at;
        status.evidence = evidence;
        status.exclusions = exclusions;
        status.leaseRates = leaseRates;
        status.message = [
          ...(offers.length || !leaseRates
            ? [`${offers.length} offers observed`]
            : []),
          ...(leaseRates ? [`${leaseRates.length} lease rates observed`] : []),
          ...(exclusions.length
            ? [`${exclusions.length} rows excluded (see evidence)`]
            : []),
        ].join("; ");
        history.push(
          ...offers.map(o => ({
            offerId: o.offerId,
            providerId: o.providerId,
            gpuModelId: o.gpuModelId,
            cloudType: o.cloudType,
            pricePerGpuHr: o.pricePerGpuHr,
            billingModel: o.billingModel,
            historyOrigin: "collector" as const,
            observedAt: o.observedAt,
            dataSource: o.dataSource,
            sourceUrl: o.sourceUrl,
            sourceSha256: o.sourceSha256,
            fx: o.fx,
          }))
        );
      } catch {
        // Never publish provider exception strings: URLs and response bodies may contain credentials.
        status.status = "error";
        status.message = "Refresh failed; retaining last verified observations";
      }
    }
    next.sources.push(status);
    next.offers.push(...offers);
  }
  next.history = [
    ...new Map(history.map(h => [`${h.offerId}:${h.observedAt}`, h])).values(),
  ];
  return snapshotSchema.parse(next);
}
export async function main() {
  const file = resolve(process.env.SNAPSHOT_FILE ?? ".data/latest.json");
  let previous: Snapshot | null = null;
  try {
    previous = readSnapshot(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const at = new Date().toISOString();
  const [gpu, compute] = await Promise.all([
    collect(previous, sources(), at),
    collectCompute(previous?.compute ?? [], at),
  ]);
  const combined = { ...gpu, compute };
  const samples = computeListings(combined)
    .filter(
      offer =>
        offer.observedAt === at && isCurrent(combined, offer, Date.parse(at))
    )
    .map(offer =>
      historySchema.parse({
        offerId: offer.offerId,
        providerId: offer.providerId,
        gpuModelId: offer.gpuModelId,
        cloudType: offer.cloudType,
        pricePerGpuHr: offer.pricePerGpuHr,
        billingModel: offer.billingModel,
        observedAt: offer.observedAt,
        dataSource: offer.dataSource,
        sourceUrl: offer.sourceUrl,
        historyOrigin: "collector",
      })
    );
  const sampledIds = new Set(samples.map(point => point.offerId));
  const snapshot = snapshotSchema.parse({
    ...combined,
    history: [
      ...gpu.history.filter(
        point => point.observedAt !== at || !sampledIds.has(point.offerId)
      ),
      ...samples,
    ],
  });
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  const serialized = writeSnapshot(snapshot);
  const bytes = Buffer.byteLength(serialized);
  if (bytes > 100 * 1024 * 1024)
    throw new Error("Snapshot exceeds collector size limit");
  await writeFile(temporary, serialized);
  await rename(temporary, file);
  // Pin the publication to the state collection actually read, not a newer concurrent run.
  await writeFile(
    `${file}.parent.json`,
    JSON.stringify({ snapshotAt: at, parent: previous?.generatedAt ?? null })
  );
  console.log(
    `Snapshot: ${snapshot.history.length.toLocaleString("en-US")} history points, ${(bytes / 1024 / 1024).toFixed(2)} MiB`
  );
  for (const source of snapshot.sources)
    console.log(`${source.name}: ${source.status} — ${source.message}`);
  for (const feed of compute)
    console.log(
      `${feed.providerName} compute: ${feed.status} — ${feed.rates.length} published rates`
    );
  if (!snapshot.sources.some(s => s.status === "ok"))
    console.warn(
      "No source refreshed successfully; snapshot reports degraded collection."
    );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch(error => {
    console.error(
      error instanceof Error &&
        error.message === "Snapshot exceeds collector size limit"
        ? error.message
        : "Collection could not safely read or publish the snapshot."
    );
    process.exitCode = 1;
  });
}
