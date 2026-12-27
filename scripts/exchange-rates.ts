import { load } from "cheerio";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fetchPublicText } from "./http";

export const ECB_URL =
  "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
export type ExchangeRates = {
  referenceDate: string;
  perEuro: Record<string, number>;
  contentSha256: string;
};

export function parseEcbRates(xml: string, at: string): ExchangeRates {
  const $ = load(xml, { xmlMode: true });
  const dated = $("Cube[time]");
  if (dated.length !== 1) throw new Error("Invalid ECB date");
  const referenceDate = dated.attr("time") ?? "";
  const date = Date.parse(`${referenceDate}T00:00:00.000Z`);
  const now = Date.parse(at);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(referenceDate) ||
    !Number.isFinite(date) ||
    new Date(date).toISOString().slice(0, 10) !== referenceDate ||
    !Number.isFinite(now) ||
    date > now ||
    now - date > 7 * 86400_000
  )
    throw new Error("ECB rate is stale or future-dated");
  const perEuro: Record<string, number> = { EUR: 1 };
  dated.find("Cube[currency][rate]").each((_, node) => {
    const code = $(node).attr("currency") ?? "";
    const raw = $(node).attr("rate") ?? "";
    if (
      !/^[A-Z]{3}$/.test(code) ||
      !/^\d+(?:\.\d+)?$/.test(raw) ||
      Number(raw) <= 0 ||
      Object.hasOwn(perEuro, code)
    )
      throw new Error("Invalid ECB currency rate");
    perEuro[code] = Number(raw);
  });
  if (!perEuro.USD) throw new Error("ECB USD rate missing");
  return {
    referenceDate,
    perEuro,
    contentSha256: createHash("sha256").update(xml).digest("hex"),
  };
}

export function convertToUsd(
  rates: ExchangeRates,
  currency: string,
  originalPriceHr: number
) {
  const base = rates.perEuro[currency];
  if (
    !base ||
    currency === "USD" ||
    !Number.isFinite(originalPriceHr) ||
    originalPriceHr <= 0
  )
    throw new Error("Unsupported currency or price");
  return {
    currency,
    originalPriceHr,
    usdPerUnit: rates.perEuro.USD / base,
    referenceDate: rates.referenceDate,
    sourceUrl: ECB_URL,
    contentSha256: rates.contentSha256,
  };
}

let cached: Promise<string> | undefined;
export async function getEcbRates(at: string) {
  cached ??= fetchPublicText(ECB_URL, "text/xml", {}, 100_000);
  const xml = await cached;
  const rates = parseEcbRates(xml, at);
  await mkdir("work/provider-evidence", { recursive: true });
  await writeFile(
    "work/provider-evidence/ecb-rates.json",
    JSON.stringify({
      sourceUrl: ECB_URL,
      retrievedAt: at,
      contentSha256: rates.contentSha256,
      xml,
    })
  );
  return rates;
}
