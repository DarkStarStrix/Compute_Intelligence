import { expect, it } from "vitest";
import { parseGlobalProvider } from "./global-provider-sources";
const at = "2026-12-27T12:00:00.000Z";

it("normalizes Singapore node prices and total GPU memory", () => {
  const html = `<p>Transparent USD pricing</p><table><thead><tr><th>SKU</th><th>GPU</th><th>Type</th><th>VRAM</th><th>CPU / RAM</th><th>Region</th><th>Price</th><th></th></tr></thead><tbody><tr><td>sg-h100-8x</td><td>H100 × 8</td><td>Bare Metal</td><td>640 GB</td><td>96c · 1024 GB</td><td>Singapore</td><td>$17.90/hr</td><td>Launch</td></tr></tbody></table>`;
  const o = parseGlobalProvider("gogpu", html, at).offers[0];
  expect(o).toMatchObject({
    gpuCount: 8,
    vramPerGpuGb: 80,
    region: "Singapore",
    totalNodePriceHr: 17.9,
  });
  expect(o.pricePerGpuHr).toBeCloseTo(17.9 / 8);
  expect(() =>
    parseGlobalProvider("gogpu", html.replace("640 GB", "641 GB"), at)
  ).toThrow();
});

it("keeps UAE whole-node costs and GPU counts", () => {
  const summary = `<table><thead><tr><th>GPU</th><th>Architecture</th><th>VRAM per GPU</th><th>Memory bandwidth</th><th>CUDA cores</th><th>Max configuration</th><th>From</th></tr></thead><tbody><tr><td>NVIDIA H100</td><td>Hopper</td><td>80 GB HBM</td><td></td><td></td><td></td><td></td></tr></tbody></table>`;
  const plan = `<table><thead><tr><th>Flavor</th><th>GPUs</th><th>vCPU</th><th>RAM</th><th>Hourly</th><th>Monthly</th><th></th></tr></thead><tbody><tr><td>GPU_H100_8x</td><td>8×</td><td>128</td><td>1024 GB</td><td>$36.00/hr</td><td>$26300/mo</td><td>Order</td></tr></tbody></table>`;
  const plans = [
    plan,
    plan.replace("8x", "4x").replace("8×", "4×"),
    plan.replace("8x", "2x").replace("8×", "2×"),
  ].join("");
  const html = `<p>All prices in USD. All GPU VMs deploy on Dubai DX1</p>${summary}${plans}`;
  const o = parseGlobalProvider("bamboozle", html, at).offers[0];
  expect(o).toMatchObject({
    gpuCount: 8,
    pricePerGpuHr: 4.5,
    totalNodePriceHr: 36,
    region: "Dubai DX1",
  });
  expect(() =>
    parseGlobalProvider("bamboozle", html.replace("8×", "7×"), at)
  ).toThrow();
});

it("uses the explicitly published USD rate in the India dual-currency table", () => {
  const html = `<p>on-demand pricing in USD. Infrastructure in Delhi NCR and Chennai</p><table><thead><tr><th>GPU Model</th><th>vRAM</th><th>vCPUs</th><th>RAM</th><th>Price / Hour</th><th>Monthly/Annual</th></tr></thead><tbody><tr><td>NVIDIA H100</td><td>80 GB</td><td>26</td><td>250 GB</td><td>₹379.05$3.99</td><td>Contact Sales</td></tr></tbody></table>`;
  const o = parseGlobalProvider("e2e", html, at).offers[0];
  expect(o).toMatchObject({
    region: "India",
    pricePerGpuHr: 3.99,
    configurationKnown: false,
  });
  expect(() =>
    parseGlobalProvider("e2e", html.replace("$3.99", ""), at)
  ).toThrow();
});
