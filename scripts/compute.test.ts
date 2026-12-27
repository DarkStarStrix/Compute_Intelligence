import { expect, it, vi } from "vitest";
import {
  collectCompute,
  fetchCloudTpu,
  parseCloudTpu,
  parseE2b,
  parseModal,
  parseSpheronCpu,
} from "./compute-feeds";
import { snapshotSchema, type Snapshot } from "../shared/catalog";
import {
  overviewSnapshot,
  readSnapshot,
  writeSnapshot,
} from "../shared/browser-snapshot";

const observedAt = "2026-11-12T03:30:00Z";
const at = "2026-11-12T03:45:00Z";
it("retries a transient TPU HTTP failure once but not a blocked response", async () => {
  const mock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      new Response("TPU page", { headers: { "content-type": "text/html" } })
    );
  vi.stubGlobal("fetch", mock);
  try {
    await expect(fetchCloudTpu()).resolves.toBe("TPU page");
    expect(mock).toHaveBeenCalledTimes(2);
    mock.mockReset().mockResolvedValue(new Response(null, { status: 403 }));
    await expect(fetchCloudTpu()).rejects.toThrow();
    expect(mock).toHaveBeenCalledTimes(1);
    mock.mockReset().mockResolvedValue(new Response(null, { status: 503 }));
    await expect(fetchCloudTpu()).rejects.toThrow("503");
    expect(mock).toHaveBeenCalledTimes(2);
    mock
      .mockReset()
      .mockResolvedValue(
        new Response("invalid type", {
          headers: { "content-type": "application/json" },
        })
      );
    await expect(fetchCloudTpu()).rejects.toThrow();
    expect(mock).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("selects the one-unit E2B rates even when a half-GiB row comes first", () => {
  const html = `<table><tr><th>vCPUs</th><th>Plan</th><th>Costs</th></tr>
    <tr><td>1</td><td>Hobby / Pro</td><td>$0.000014/s</td></tr></table>
    <table><tr><th>Memory (GiB)</th><th>Plan</th><th>Costs</th></tr>
    <tr><td>0.5</td><td>Hobby / Pro</td><td>$0.00000225/s</td></tr>
    <tr><td>1</td><td>Hobby / Pro</td><td>$0.0000045/s</td></tr></table>`;
  expect(parseE2b(html)[0]).toMatchObject({
    price: 0.1656,
    vcpus: 2,
    memoryGb: 4,
  });
  expect(() =>
    parseE2b(html.replace("$0.0000045/s", "$0.0000045/month"))
  ).toThrow();
  expect(() => parseE2b(html.replace("<td>0.5</td>", "<td>1</td>"))).toThrow();
});
it("uses Modal active-resource sandbox rates instead of the fixed-billing equivalents", () => {
  const html = `<body>Modal Sandbox pricing Compute costs Per hour Per second
    CPU (non-preemptible) *minimum of 0.125 cores per sandbox $0.00003942/core/sec equivalent to $0.00001389/core/sec fixed billing
    Memory (non-preemptible) *minimum of 128 MiB per sandbox $0.00000667/GiB/sec equivalent to $0.000005/GiB/sec fixed billing
    Why serverless?</body>`;
  expect(parseModal(html)[1]).toMatchObject({
    price: 0.23796,
    vcpus: 2,
    memoryGb: 4,
  });
  expect(() =>
    parseModal(html.replace("$0.00003942/core/sec", "$0.00003942/core/month"))
  ).toThrow();
});
it("reads Modal's current sandbox prices without confusing active and fixed rates", () => {
  const html = `<body>Functions &amp; Servers Physical core (2 vCPU equivalent)
    Sandboxes Active billing on CPU and memory, only pay for what you use.
    Compute costs Hour Per hour Second Per second
    CPU *minimum of 0.125 cores per sandbox $0.00003942 0.00003942 / core / sec $0.1419 0.1419 / core / h equivalent to $0.05/core/h fixed billing
    Memory *minimum of 128 MiB per sandbox $0.00000667 0.00000667 / GiB / sec $0.024 0.024 / GiB / h equivalent to $0.018/GiB/h fixed billing
    Storage &amp; Networking</body>`;
  expect(parseModal(html)[1]).toMatchObject({
    price: 0.23796,
    vcpus: 2,
    memoryGb: 4,
  });
  expect(() =>
    parseModal(html.replace("/ core / sec", "/ core / month"))
  ).toThrow();
  expect(() =>
    parseModal(html.replace("Physical core (2 vCPU equivalent)", "CPU"))
  ).toThrow();
});
const cpuRow = {
  provider: "data-crunch",
  offerId: "CPU-TURIN.4V.16G",
  name: "0x AMD Turin",
  vcpus: 4,
  memory: 16,
  storage: 500,
  gpuCount: 0,
  price: 0.222,
  available: true,
  maintenance: false,
  instanceType: "DEDICATED",
  clusters: ["Finland 3"],
};
const cpuFeed = {
  page: 1,
  total: 1,
  totalPages: 1,
  data: [{ offers: [cpuRow] }],
};

it("keeps the Spheron hourly rate per instance and rejects GPU rows in the CPU catalog", () => {
  expect(parseSpheronCpu(cpuFeed)).toMatchObject([
    {
      kind: "cpu",
      price: 0.222,
      vcpus: 4,
      region: "Finland 3",
      availability: "available",
    },
  ]);
  expect(() =>
    parseSpheronCpu({
      ...cpuFeed,
      data: [{ offers: [{ ...cpuRow, gpuCount: 1 }] }],
    })
  ).toThrow();
});

it("carries TPU model names across regions and rejects monthly rates", () => {
  const html = `<section><button aria-label="Hourly" aria-checked="true">Hourly</button><div>
    <table><tr><th>Cloud TPU Version (per chip-hour)</th><th>Region</th><th>Location</th><th>On Demand (USD)</th></tr>
    <tr><td rowspan="2">Ironwood</td><td>us-central1</td><td>Iowa</td><td>$12.00</td><td>$6.00</td><td>N/A</td><td>$8.40</td><td>$5.40</td></tr>
    <tr><td>europe-west2</td><td>London</td><td>$13.20</td><td>$6.00</td><td>N/A</td><td>$9.24</td><td>$5.94</td></tr>
    </table></div></section>`;
  expect(parseCloudTpu(html)).toMatchObject([
    { model: "Ironwood", kind: "tpu", price: 12, availability: "unknown" },
    { model: "Ironwood", price: 13.2, region: "London · europe-west2" },
  ]);
  expect(
    parseCloudTpu(html.replace("Cloud TPU Version", "TPU Version"))[0].price
  ).toBe(12);
  expect(() =>
    parseCloudTpu(html.replace('aria-checked="true"', 'aria-checked="false"'))
  ).toThrow("hourly");
});

it("publishes non-GPU observations separately and retains an unavailable feed's last snapshot", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.includes("spheron.ai")
        ? new Response(JSON.stringify(cpuFeed), {
            headers: { "content-type": "application/json" },
          })
        : new Response(null, { status: 503 })
    )
  );
  try {
    const feeds = await collectCompute([], observedAt);
    expect(feeds.find(feed => feed.providerId === "spheron")?.status).toBe(
      "ok"
    );
    expect(feeds.find(feed => feed.providerId === "gcp")).toMatchObject({
      status: "error",
      observedAt: null,
      rates: [],
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const retained = await collectCompute(feeds, at);
    const snapshot: Snapshot = {
      version: 1,
      generatedAt: at,
      offers: [],
      history: [],
      sources: [],
      compute: retained,
    };
    const roundTrip = readSnapshot(JSON.parse(writeSnapshot(snapshot)));
    const published = snapshotSchema.parse(overviewSnapshot(roundTrip));
    expect(published.offers).toHaveLength(0);
    expect(published.history).toHaveLength(0);
    expect(
      published.compute?.find(feed => feed.providerId === "spheron")
    ).toMatchObject({
      status: "error",
      observedAt,
      rates: [{ price: 0.222 }],
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
