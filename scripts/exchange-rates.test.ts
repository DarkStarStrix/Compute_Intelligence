import { describe, expect, it } from "vitest";
import { parseEcbRates, convertToUsd } from "./exchange-rates";
import { parseGlobalProvider } from "./global-provider-sources";
import { offerSchema } from "../shared/catalog";
import { collect } from "./collect";
import { readSnapshot, writeSnapshot } from "../shared/browser-snapshot";
import { offerView } from "../mcp/service";

const at = "2026-12-27T12:00:00.000Z";
const xml = `<Envelope><Cube><Cube time="2026-12-24"><Cube currency="USD" rate="1.1"/><Cube currency="AUD" rate="1.65"/><Cube currency="INR" rate="99"/></Cube></Cube></Envelope>`;
const rates = parseEcbRates(xml, at);
const inference = `<table><thead><tr><th>GPU</th><th>VRAM</th><th>Price</th></tr></thead><tbody><tr><td>H100 SXM</td><td>80 GB</td><td>5.00 €/h</td></tr></tbody></table>`;
const poxif = `<p>Prices per GPU, per hour, in AUD. Sydney-hosted.</p><table><thead><tr><th>GPU</th><th>Memory</th><th>Included per GPU</th><th>Interconnect</th><th>On-demand / GPU-hr</th><th>Action</th></tr></thead><tbody><tr><td><div class="gpu-name"><strong>NVIDIA B200</strong></div></td><td data-label="Memory"><b>180 GB HBM</b></td><td data-label="Included per GPU">8× GPU nodes</td><td></td><td><span class="rate-main"><span class="money">A$3.30</span></span><span class="rate-sub">Spot from A$1.65</span></td><td><a data-price-it="gpu-b200"></a></td></tr></tbody></table>`;

describe("ECB currency conversion", () => {
  it("uses EUR-based cross rates and records the fixing and source digest", () => {
    expect(convertToUsd(rates, "EUR", 5)).toMatchObject({
      originalPriceHr: 5,
      usdPerUnit: 1.1,
      referenceDate: "2026-12-24",
    });
    expect(convertToUsd(rates, "AUD", 3.3).usdPerUnit).toBeCloseTo(2 / 3);
    expect(convertToUsd(rates, "INR", 99).usdPerUnit).toBeCloseTo(1.1 / 99);
    expect(rates.contentSha256).toMatch(/^[a-f0-9]{64}$/);
  });
  it("rejects missing, invalid, duplicate, stale and future exchange rates", () => {
    expect(() => convertToUsd(rates, "JPY", 1)).toThrow();
    expect(() => convertToUsd(rates, "EUR", 0)).toThrow();
    expect(() =>
      parseEcbRates(xml.replace('currency="USD"', 'currency="ZZZ"'), at)
    ).toThrow();
    expect(() =>
      parseEcbRates(xml.replace('rate="1.1"', 'rate="-1"'), at)
    ).toThrow();
    expect(() =>
      parseEcbRates(
        xml.replace(
          "</Cube></Cube></Envelope>",
          '<Cube currency="USD" rate="1.1"/></Cube></Cube></Envelope>'
        ),
        at
      )
    ).toThrow();
    expect(() => parseEcbRates(xml, "2027-01-02T12:00:00.000Z")).toThrow(
      /stale/
    );
    expect(() => parseEcbRates(xml, "2026-12-23T12:00:00.000Z")).toThrow(
      /future/
    );
  });
  it("normalizes prices and rejects corrupted conversion metadata", () => {
    const [item] = parseGlobalProvider(
      "inferencekey",
      inference,
      at,
      rates
    ).offers;
    expect(item.pricePerGpuHr).toBeCloseTo(5.5);
    expect(item.sourcePriceHr).toBe(5);
    expect(item.fx).toMatchObject({ currency: "EUR", originalPriceHr: 5 });
    expect(() => offerSchema.parse({ ...item, pricePerGpuHr: 4 })).toThrow();
    expect(() =>
      offerSchema.parse({ ...item, fx: { ...item.fx, originalPriceHr: 4 } })
    ).toThrow();
    expect(() => parseGlobalProvider("inferencekey", inference, at)).toThrow();
  });
  it("keeps multi-GPU AUD price and spot rates correctly normalized", () => {
    const offers = parseGlobalProvider("poxif", poxif, at, rates).offers;
    expect(offers).toHaveLength(2);
    expect(offers[0].pricePerGpuHr).toBeCloseTo(2.2);
    expect(offers[0].totalNodePriceHr).toBeCloseTo(17.6);
    expect(offers[0].gpuCount).toBe(8);
    expect(offers[1].pricePerGpuHr).toBeCloseTo(1.1);
    expect(offers[1].billingModel).toBe("spot");
  });
  it("retains each historic conversion through durable snapshot packing", async () => {
    const source = {
      id: "inferencekey",
      name: "InferenceKey",
      configured: true,
      connected: true,
      fetch: async () =>
        parseGlobalProvider("inferencekey", inference, at, rates),
    };
    const collected = await collect(null, [source], at);
    const restored = readSnapshot(JSON.parse(writeSnapshot(collected)));
    expect(restored.offers[0].fx).toEqual(collected.offers[0].fx);
    expect(restored.history[0].fx).toEqual(collected.offers[0].fx);
    const view = offerView(restored, restored.offers[0], Date.parse(at));
    expect(view.fx).toEqual(collected.offers[0].fx);
    expect(view.minRentalGpus).toBeNull();
    const failure = {
      ...source,
      fetch: async () => {
        throw new Error("exchange rates unavailable");
      },
    };
    const retained = await collect(
      restored,
      [failure],
      "2026-12-27T13:00:00.000Z"
    );
    expect(retained.sources[0].status).toBe("error");
    expect(retained.sources[0].lastSuccessAt).toBe(at);
    expect(retained.offers[0].observedAt).toBe(at);
    expect(retained.offers[0].fx).toEqual(collected.offers[0].fx);
  });
});
