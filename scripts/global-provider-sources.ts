import { createHash } from "node:crypto";
import { load } from "cheerio";
import { addedProviders } from "../shared/added-providers";
import type { GpuOffer, SourceResult } from "../shared/catalog";
import {
  convertToUsd,
  getEcbRates,
  type ExchangeRates,
} from "./exchange-rates";
import { fetchPricingPage } from "./pricing-pages";
import { providerOffer } from "./provider-offer";
import type { Source } from "./providers";

const pages = {
  inferencekey: "https://inferencekey.com/cloud",
  poxif: "https://www.poxif.com/gpu-cloud.html",
  gogpu: "https://www.gogpu.net/vmPrice",
  bamboozle: "https://bamboozle.me/compute/gpu/",
  e2e: "https://www.e2enetworks.com/gpu-cloud",
} as const;
type Id = keyof typeof pages;
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
function number(s: string, regex: RegExp) {
  const m = regex.exec(clean(s));
  if (!m || Number(m[1]) <= 0)
    throw new Error("Invalid provider rate or quantity");
  return Number(m[1]);
}

export function parseGlobalProvider(
  id: Id,
  html: string,
  at: string,
  rates?: ExchangeRates
): SourceResult {
  const $ = load(html);
  const digest = createHash("sha256").update(html).digest("hex");
  const offers: GpuOffer[] = [];
  const offer = (
    model: string,
    config: Omit<Parameters<typeof providerOffer>[2], "at" | "url" | "digest">
  ) =>
    offers.push(
      providerOffer(id, model, { ...config, at, url: pages[id], digest })
    );
  const tables = $("table").toArray();
  const header = (table: (typeof tables)[number]) =>
    clean(
      $(table)
        .find("tr")
        .first()
        .children()
        .map((_, e) => clean($(e).text()))
        .get()
        .join("|")
    );
  const cells = (row: (typeof tables)[number]) =>
    $(row)
      .children("td,th")
      .map((_, e) => clean($(e).text()))
      .get();

  if (id === "inferencekey") {
    if (!rates) throw new Error("ECB rates unavailable");
    const matches = tables.filter(t => header(t) === "GPU|VRAM|Price");
    if (matches.length !== 1) throw new Error("InferenceKey table changed");
    $(matches[0])
      .find("tbody tr")
      .each((_, row) => {
        const [model, vram, price] = cells(row);
        if (!model || !vram || !price)
          throw new Error("InferenceKey row changed");
        const raw = number(price, /^(\d+(?:\.\d+)?)\s*€\/h$/);
        offer(model, {
          id: model.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
          vram: number(vram, /^(\d+)\s*GB$/),
          rate: raw,
          basis: "per_gpu_hour",
          fx: convertToUsd(rates, "EUR", raw),
        });
      });
  } else if (id === "poxif") {
    if (
      !rates ||
      !$("body").text().includes("Prices per GPU, per hour, in AUD") ||
      !$("body").text().includes("Sydney-hosted")
    )
      throw new Error("Poxif rates or units unavailable");
    const matches = tables.filter(
      t =>
        header(t) ===
        "GPU|Memory|Included per GPU|Interconnect|On-demand / GPU-hr|Action"
    );
    if (matches.length !== 1) throw new Error("Poxif table changed");
    $(matches[0])
      .find("tbody tr")
      .each((_, row) => {
        const model = clean($(row).find(".gpu-name strong").text());
        const vram = number(
          $(row).find('[data-label="Memory"] b').text(),
          /^(\d+)\s*GB\b/
        );
        const raw = number(
          $(row).find(".rate-main .money").text(),
          /^A\$(\d+(?:\.\d+)?)$/
        );
        const key = $(row).find("[data-price-it]").attr("data-price-it");
        if (!model || !key || !/^[a-z0-9-]+$/.test(key))
          throw new Error("Poxif row changed");
        const specs = clean(
          $(row).find('[data-label="Included per GPU"]').text()
        );
        const fixedEight =
          /\b8× GPU nodes\b/.test(specs) && !/\bor\b/.test(specs);
        const common = {
          id: `${key}:on-demand`,
          vram,
          count: fixedEight ? 8 : undefined,
          region: "Australia",
          rate: raw,
          basis: "per_gpu_hour" as const,
          fx: convertToUsd(rates, "AUD", raw),
        };
        offer(model, common);
        const spot = clean($(row).find(".rate-sub").text());
        if (spot === "Spot not offered") return;
        const spotPrice = number(spot, /^Spot from A\$(\d+(?:\.\d+)?)$/);
        offer(model, {
          ...common,
          id: `${key}:spot`,
          rate: spotPrice,
          fx: convertToUsd(rates, "AUD", spotPrice),
          billing: "spot",
        });
      });
  } else if (id === "gogpu") {
    const matches = tables.filter(
      t => header(t) === "SKU|GPU|Type|VRAM|CPU / RAM|Region|Price|"
    );
    if (matches.length !== 1 || !$("body").text().includes("USD pricing"))
      throw new Error("GoGPU table changed");
    $(matches[0])
      .find("tbody tr")
      .each((_, row) => {
        const [sku, gpu, type, memory, cpuRam, region, price] = cells(row);
        const model = /^(.+)\s*×\s*(\d+)$/.exec(gpu ?? "");
        const specs = /^(\d+)c\s*·\s*(\d+) GB$/.exec(cpuRam ?? "");
        if (
          !model ||
          !specs ||
          !/^[a-z0-9-]+$/.test(sku) ||
          !region ||
          !["Cloud VM", "Bare Metal"].includes(type)
        )
          throw new Error("GoGPU row changed");
        const count = Number(model[2]);
        const totalMemory = number(memory, /^(\d+) GB$/);
        if (totalMemory % count !== 0) throw new Error("GoGPU memory mismatch");
        offer(model[1], {
          id: sku,
          count,
          vram: totalMemory / count,
          vcpus: Number(specs[1]),
          ram: Number(specs[2]),
          region,
          rate: number(price, /^\$(\d+(?:\.\d+)?)\/hr$/),
          basis: "per_instance_hour",
          tier: type,
        });
      });
  } else if (id === "bamboozle") {
    if (
      !$("body").text().includes("All prices in USD") ||
      !$("body").text().includes("All GPU VMs deploy on Dubai DX1")
    )
      throw new Error("Bamboozle currency unavailable");
    const inventory = tables.filter(
      t =>
        header(t) ===
        "GPU|Architecture|VRAM per GPU|Memory bandwidth|CUDA cores|Max configuration|From"
    );
    if (inventory.length !== 1)
      throw new Error("Bamboozle GPU specifications changed");
    const memory = new Map<string, number>();
    $(inventory[0])
      .find("tbody tr")
      .each((_, row) => {
        const c = cells(row);
        const m = /^NVIDIA (\w+)$/.exec(c[0] ?? "");
        if (m) memory.set(m[1], number(c[2], /^(\d+) GB\b/));
      });
    const plans = tables.filter(
      t => header(t) === "Flavor|GPUs|vCPU|RAM|Hourly|Monthly|"
    );
    if (plans.length !== 3) throw new Error("Bamboozle plan tables incomplete");
    for (const table of plans)
      $(table)
        .find("tbody tr")
        .each((_, row) => {
          const [sku, gpu, cpu, ram, price] = cells(row);
          const shape = /^GPU_(\w+)_(\d+)x$/.exec(sku ?? "");
          if (!shape || gpu !== `${shape[2]}×` || !memory.has(shape[1]))
            throw new Error("Bamboozle plan changed");
          offer(shape[1], {
            id: sku,
            count: Number(shape[2]),
            vram: memory.get(shape[1])!,
            vcpus: number(cpu, /^(\d+)$/),
            ram: number(ram, /^(\d+) GB$/),
            region: "Dubai DX1",
            rate: number(price, /^\$(\d+(?:\.\d+)?)\/hr$/),
            basis: "per_instance_hour",
          });
        });
  } else {
    const matches = tables.filter(
      t => header(t) === "GPU Model|vRAM|vCPUs|RAM|Price / Hour|Monthly/Annual"
    );
    if (
      matches.length !== 1 ||
      !$("body").text().includes("on-demand pricing in USD") ||
      !$("body").text().includes("Infrastructure in Delhi NCR and Chennai")
    )
      throw new Error("E2E pricing table changed");
    $(matches[0])
      .find("tbody tr")
      .each((_, row) => {
        const [label, vram, cpu, ram, price] = cells(row);
        if (!/^NVIDIA /.test(label ?? ""))
          throw new Error("E2E GPU row changed");
        const model = label.replace(/(\d{3})(\d{2}GB)$/, "$1 $2");
        const usd = /\$(\d+(?:\.\d+)?)$/.exec(price ?? "");
        if (!usd) throw new Error("E2E USD rate missing");
        const mem = number(vram, /^(\d+) GB$/);
        offer(model, {
          id: model.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
          vram: mem,
          vcpus: number(cpu, /^(\d+)$/),
          ram: number(ram, /^(\d+) GB$/),
          region: "India",
          rate: Number(usd[1]),
          basis: "per_gpu_hour",
        });
      });
  }
  if (!offers.length) throw new Error("Empty provider pricing table");
  return {
    offers,
    evidence: {
      sourceUrl: pages[id],
      retrievedAt: at,
      contentSha256: digest,
      parserVersion: `${id}-html-1`,
    },
  };
}

export function globalProviderSources(): Source[] {
  return (Object.keys(pages) as Id[]).map(id => ({
    id,
    name: addedProviders[id].name,
    configured: true,
    connected: true,
    fetch: async at => {
      const rates =
        id === "inferencekey" || id === "poxif"
          ? await getEcbRates(at)
          : undefined;
      return fetchPricingPage(
        id,
        pages[id],
        at,
        (html, time) => parseGlobalProvider(id, html, time, rates),
        2_000_000,
        true
      );
    },
  }));
}
