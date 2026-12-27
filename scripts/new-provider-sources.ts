import { createHash } from "node:crypto";
import { load } from "cheerio";
import { addedProviders } from "../shared/added-providers";
import type { SourceResult, GpuOffer } from "../shared/catalog";
import { providerOffer } from "./provider-offer";
import { fetchPricingPage } from "./pricing-pages";
import type { Source } from "./providers";

const pages = {
  fluid: "https://fluid.sh/pricing",
  salad: "https://salad.com/pricing/",
  gpuwerk: "https://gpuwerk.com/pricing/",
  neysa: "https://neysa.ai/pricing/",
  hostinger: "https://www.hostinger.com/gpu-hosting",
  together: "https://www.together.ai/pricing",
} as const;
type Id = keyof typeof pages;
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const money = (s: string, pattern: RegExp) => {
  const match = pattern.exec(clean(s));
  if (!match || Number(match[1]) <= 0)
    throw new Error("Unexpected hourly rate");
  return Number(match[1]);
};

export function parseNewProvider(
  id: Id,
  html: string,
  at: string
): SourceResult {
  const $ = load(html);
  const digest = createHash("sha256").update(html).digest("hex");
  const offer = (
    model: string,
    config: Omit<Parameters<typeof providerOffer>[2], "at" | "url" | "digest">
  ) => providerOffer(id, model, { ...config, at, url: pages[id], digest });
  const offers: GpuOffer[] = [];
  if (id === "fluid") {
    const group = $('[aria-label="Machine for the estimate"]');
    if (group.length !== 1 || !group.text().includes("CPU and memory included"))
      throw new Error("Fluid rate card changed");
    group.find("label.hb-pr-row").each((_, row) => {
      const model = clean($(row).find(".hb-pr-chip").text());
      if (/vCPU/i.test(model)) return;
      const memory = /^(\d+)\s*GB$/.exec(
        clean($(row).find(".hb-pr-mem").text())
      );
      if (!/^[A-Z0-9 ]+$/.test(model) || !memory)
        throw new Error("Fluid GPU row changed");
      offers.push(
        offer(model, {
          id: `job:${model.toLowerCase().replaceAll(" ", "-")}:${memory[1]}`,
          count: 1,
          vram: Number(memory[1]),
          rate: money(
            $(row).find(".hb-pr-rate").text(),
            /^\$(\d+(?:\.\d+)?)\s*per\s*hour$/
          ),
          basis: "per_gpu_hour",
          billing: "spot",
          tier: "interruptible job",
        })
      );
    });
  } else if (id === "salad") {
    const table = $("table").filter(
      (_, t) =>
        clean($(t).find("tr").first().text()) ===
        "GPUVRAMHighMediumLowLowest$/mo (Lowest)"
    );
    if (table.length !== 1 || !$("body").text().includes("USD per GPU-hour"))
      throw new Error("Salad rate card changed");
    table.find("tbody tr").each((_, row) => {
      const cells = $(row)
        .children("td")
        .map((_, c) => clean($(c).text()))
        .get();
      const mem = /^(\d+) GB$/.exec(cells[1] ?? "");
      if (cells.length !== 7 || !/^RTX [\w ]+$/.test(cells[0]) || !mem)
        throw new Error("Salad GPU row changed");
      for (const [index, tier] of [
        [2, "high"],
        [3, "medium"],
        [4, "low"],
        [5, "lowest"],
      ] as const)
        offers.push(
          offer(cells[0], {
            id: `${cells[0].toLowerCase().replaceAll(" ", "-")}:${tier}`,
            count: 1,
            vram: Number(mem[1]),
            rate: money(cells[index], /^\$(\d+(?:\.\d+)?)$/),
            basis: "per_gpu_hour",
            billing: "on-demand",
            tier: `community ${tier} priority (interruptible)`,
          })
        );
    });
  } else if (id === "gpuwerk") {
    const seen = new Set<string>();
    $("table").each((_, table) => {
      const header = clean($(table).find("tr").first().text());
      const single =
        header === "GPUGPU memoryHourly rateDeploy or set a watchdog";
      const cluster =
        header === "ServerGPU memoryHourly rateDeploy or set a watchdog";
      if (!single && !cluster) return;
      if (seen.has(header)) throw new Error("Duplicate GPUwerk rate table");
      seen.add(header);
      if (!$(table).find("tbody tr").length)
        throw new Error("Empty GPUwerk rate table");
      $(table)
        .find("tbody tr")
        .each((_, row) => {
          const modelText = clean($(row).find("th a").first().text());
          const clusterModel = /^(\d+)× (.+) server$/.exec(modelText);
          const count = single ? 1 : Number(clusterModel?.[1]);
          const model = single ? modelText : clusterModel?.[2];
          const mem = /^(?:(\d+)\s*×\s*)?(\d+) GB\b/.exec(
            clean($(row).find('[data-label="GPU memory"]').text())
          );
          const rateEl = $(row).find('[data-label="Hourly rate"] [data-rate]');
          const key = rateEl.attr("data-rate");
          if (
            !model ||
            !count ||
            !mem ||
            (mem[1] !== undefined && Number(mem[1]) !== count) ||
            !key ||
            !/^[a-z0-9-]+$/.test(key) ||
            !/^\$\d+(?:\.\d+)?\s*\/\s*hour$/.test(
              clean($(row).find('[data-label="Hourly rate"]').text())
            )
          )
            throw new Error("GPUwerk row changed");
          offers.push(
            offer(model, {
              id: key,
              count,
              vram: Number(mem[2]),
              rate: money(rateEl.text(), /^\$(\d+(?:\.\d+)?)$/),
              basis: "per_instance_hour",
            })
          );
        });
    });
    if (seen.size !== 2) throw new Error("Incomplete GPUwerk rate card");
  } else if (id === "neysa") {
    $(".tabcard").each((_, row) => {
      const price = $(row).find(".pricebtch");
      if (!price.length) return;
      if (/^\$[\d,.]+\s*\/\s*month$/.test(clean(price.text()))) return;
      const model = /^(.*?)\s*\((\d+)GB\)$/.exec(
        clean($(row).children("p").first().text())
      );
      if (!model) throw new Error("Neysa GPU row changed");
      offers.push(
        offer(model[1], {
          id: model[1].toLowerCase().replaceAll(" ", "-"),
          vram: Number(model[2]),
          rate: money(
            price.text(),
            /^Starts at\s*\$(\d+(?:\.\d+)?)\s*\/\s*hour$/
          ),
          basis: "per_gpu_hour",
        })
      );
    });
  } else if (id === "hostinger") {
    $(".h-gpu-pricing-card").each((_, row) => {
      const model = clean($(row).find("h3").first().text());
      const price = clean($(row).find(".h-gpu-pricing-card__price").text());
      const memory = /(\d+)\s*GB\s*VRAM/.exec(
        clean($(row).find(".h-gpu-pricing-card__specs").text())
      );
      if (!model || !memory) throw new Error("Hostinger GPU row changed");
      offers.push(
        offer(model, {
          id: model
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/-$/, ""),
          vram: Number(memory[1]),
          rate: money(price, /^From\s*\$(\d+(?:\.\d+)?)\s*\/hour$/),
          basis: "per_gpu_hour",
        })
      );
    });
  } else {
    const table = $("table").filter(
      (_, t) =>
        clean($(t).find("tr").first().text()) ===
        "HardwareAll prices per gpu per hourOn-demandPay as you goReserved"
    );
    if (table.length !== 1) throw new Error("Together GPU rate card changed");
    table.find("tbody tr").each((_, row) => {
      const cells = $(row)
        .children("td")
        .map((_, c) => clean($(c).text()))
        .get();
      if (cells.length !== 3) throw new Error("Together GPU row changed");
      if (cells[1] === "Contact Sales") return;
      if (!/^NVIDIA [A-Z0-9 ]+$/.test(cells[0]))
        throw new Error("Together GPU model changed");
      offers.push(
        offer(cells[0], {
          id: cells[0].toLowerCase().replaceAll(" ", "-"),
          rate: money(cells[1], /^\$(\d+(?:\.\d+)?)$/),
          basis: "per_gpu_hour",
        })
      );
    });
  }
  if (!offers.length) throw new Error("Empty GPU rate card");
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

export function newProviderSources(): Source[] {
  return (Object.keys(pages) as Id[]).map(id => ({
    id,
    name: addedProviders[id].name,
    configured: true,
    connected: true,
    fetch: at =>
      fetchPricingPage(
        id,
        pages[id],
        at,
        (html, timestamp) => parseNewProvider(id, html, timestamp),
        2_000_000,
        id !== "hostinger"
      ),
  }));
}
