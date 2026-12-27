import { describe, expect, it } from "vitest";
import { parseNewProvider } from "./new-provider-sources";

const at = "2026-12-25T00:00:00.000Z";
// Minimal structure from the providers' public pricing pages, retrieved 2026-12-26.
const samples = {
  fluid: `<div aria-label="Machine for the estimate">CPU and memory included<label class="hb-pr-row"><span class="hb-pr-chip">H100</span><span class="hb-pr-mem">80 GB</span><span class="hb-pr-rate">$3.00<span> per hour</span></span></label></div>`,
  salad: `<p>USD per GPU-hour</p><table><thead><tr><th>GPU</th><th>VRAM</th><th>High</th><th>Medium</th><th>Low</th><th>Lowest</th><th>$/mo (Lowest)</th></tr></thead><tbody><tr><td>RTX 4090</td><td>24 GB</td><td>$0.440</td><td>$0.347</td><td>$0.253</td><td>$0.160</td><td>$116.80</td></tr></tbody></table>`,
  gpuwerk: `<table><thead><tr><th>GPU</th><th>GPU memory</th><th>Hourly rate</th><th>Deploy or set a watchdog</th></tr></thead><tbody><tr><th><a>L4</a></th><td data-label="GPU memory">24 GB GDDR6</td><td data-label="Hourly rate"><span data-rate="l4-1x">$0.49</span> / hour</td><td>watchdog</td></tr></tbody></table><table><thead><tr><th>Server</th><th>GPU memory</th><th>Hourly rate</th><th>Deploy or set a watchdog</th></tr></thead><tbody><tr><th><a>8× H100 server</a></th><td data-label="GPU memory">8 × 80 GB HBM3</td><td data-label="Hourly rate"><span data-rate="h100-8x">$21.52</span> / hour</td><td>watchdog</td></tr></tbody></table>`,
  neysa: `<div class="tabcard"><p>H100 SXM (80GB)</p><p class="pricebtch">Starts at <strong>$4.39</strong> / hour</p></div><div class="tabcard"><p>8 x H100 SXM (640GB)</p><p class="pricebtch">$12,422.59 / month</p></div>`,
  hostinger: `<div class="h-gpu-pricing-card"><h3>RTX 4090</h3><div class="h-gpu-pricing-card__price">From $0.42/hour</div><div class="h-gpu-pricing-card__specs">24GB VRAM</div></div>`,
  together: `<table><thead><tr><th>Hardware</th><th>All prices per gpu per hour</th><th>On-demand</th><th>Pay as you go</th><th>Reserved</th></tr></thead><tbody><tr><td>NVIDIA HGX H100</td><td>$5.49</td><td>Contact Sales</td></tr><tr><td>NVIDIA GB200 NVL72</td><td>Contact Sales</td><td>Contact Sales</td></tr></tbody></table>`,
} as const;

describe("additional first-party provider rate cards", () => {
  it.each(Object.keys(samples) as (keyof typeof samples)[])(
    "parses %s and rejects missing content",
    id => {
      const { offers, evidence } = parseNewProvider(id, samples[id], at);
      expect(offers.length).toBeGreaterThan(0);
      expect(
        offers.every(
          o =>
            o.providerId === id &&
            o.availability === "unknown" &&
            o.sourceSha256 === evidence?.contentSha256
        )
      ).toBe(true);
      expect(() => parseNewProvider(id, "<html></html>", at)).toThrow();
    }
  );
  it("normalizes an eight GPU whole-node hourly price", () => {
    const offer = parseNewProvider("gpuwerk", samples.gpuwerk, at).offers.find(
      o => o.offerId === "gpuwerk:h100-8x"
    );
    expect(offer).toMatchObject({
      gpuCount: 8,
      totalNodePriceHr: 21.52,
      pricePerGpuHr: 2.69,
      priceBasis: "per_instance_hour",
    });
  });
  it("keeps Salad's interruptible priority tiers separate", () => {
    const offers = parseNewProvider("salad", samples.salad, at).offers;
    expect(offers.map(o => o.pricePerGpuHr)).toEqual([
      0.44, 0.347, 0.253, 0.16,
    ]);
    expect(
      offers.every(
        o =>
          o.billingModel === "on-demand" &&
          o.cloudType.includes("interruptible")
      )
    ).toBe(true);
    expect(new Set(offers.map(o => o.offerId)).size).toBe(4);
  });
  it("does not treat starting prices as proof of a single-GPU configuration", () => {
    for (const id of ["neysa", "hostinger", "together"] as const)
      expect(
        parseNewProvider(id, samples[id], at).offers[0].configurationKnown
      ).toBe(false);
  });
  it("rejects malformed hourly prices rather than using monthly prices", () => {
    expect(() =>
      parseNewProvider("neysa", samples.neysa.replace("$4.39", "TBD"), at)
    ).toThrow();
    expect(() =>
      parseNewProvider("gpuwerk", samples.gpuwerk.replace("$21.52", "N/A"), at)
    ).toThrow();
  });
});
