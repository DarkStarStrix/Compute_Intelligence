import { fetchPublicText } from "./http";
import { z } from "zod";
import { offerSchema, type GpuOffer } from "../shared/catalog";

import { gpuId } from "./gpu";
export { gpuId } from "./gpu";
import type { SourceResult } from "../shared/catalog";
import { additionalPricingSources } from "./additional-pricing";
import { expandedSources } from "./expanded-sources";
import { publicPricingSources } from "./pricing-pages";
import { providerFeedSources } from "./provider-feeds";
import { providerRateCardSources } from "./provider-rate-cards";
import { newProviderSources } from "./new-provider-sources";
import { globalProviderSources } from "./global-provider-sources";

const nullableNumber = z.number().finite().nonnegative().nullable();
const capacitySchema = z
  .object({
    uninterruptablePrice: nullableNumber,
    stockStatus: z.string().nullable(),
  })
  .nullable();
const runpodSchema = z.object({
  data: z.object({
    gpuTypes: z.array(
      z.object({
        id: z.string(),
        displayName: z.string().min(1),
        memoryInGb: z.number().nonnegative(),
        secureCloud: z.boolean(),
        communityCloud: z.boolean(),
        securePrice: nullableNumber,
        communityPrice: nullableNumber,
        secure: capacitySchema,
        community: capacitySchema,
      })
    ),
  }),
});

export function parseRunpod(payload: unknown, observedAt: string): GpuOffer[] {
  if (typeof payload === "object" && payload && "errors" in payload)
    throw new Error("Provider GraphQL error");
  const { data } = runpodSchema.parse(payload);
  return data.gpuTypes.flatMap(gpu =>
    (["secure", "community"] as const).flatMap(cloud => {
      if (!(cloud === "secure" ? gpu.secureCloud : gpu.communityCloud))
        return [];
      // Catalog prices are per GPU-hour. Capacity is a separate observation, never inferred from a price.
      const price = cloud === "secure" ? gpu.securePrice : gpu.communityPrice;
      if (!price) return [];
      const stock = gpu[cloud]?.stockStatus;
      const availability =
        stock === "High" || stock === "Medium"
          ? "available"
          : stock === "Low"
            ? "limited"
            : stock === "None"
              ? "unavailable"
              : "unknown";
      return [
        offerSchema.parse({
          offerId: `runpod:${gpu.id}:${cloud}`,
          providerId: "runpod",
          providerName: "RunPod",
          gpuModelId: gpuId(gpu.displayName, gpu.memoryInGb),
          gpuModelName: gpu.displayName,
          gpuCount: 1,
          configurationKnown: false,
          vramPerGpuGb: gpu.memoryInGb || null,
          vcpus: null,
          ramGb: null,
          region: "Not specified",
          pricePerGpuHr: price,
          totalNodePriceHr: price,
          availability,
          providerLink: "https://www.runpod.io/pricing",
          sourceUrl: "https://api.runpod.io/graphql",
          cloudType: cloud,
          dataSource: "api",
          observedAt,
        }),
      ];
    })
  );
}
export interface Source {
  id: string;
  name: string;
  configured: boolean;
  connected: boolean;
  fetch: (at: string) => Promise<SourceResult>;
}
export function sources(): Source[] {
  return [
    {
      id: "runpod",
      name: "RunPod",
      configured: true,
      connected: true,
      fetch: async at => ({
        offers: parseRunpod(
          JSON.parse(
            await fetchPublicText(
              "https://api.runpod.io/graphql",
              "application/json",
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  query: `{ gpuTypes { id displayName memoryInGb secureCloud communityCloud securePrice communityPrice secure: lowestPrice(input: {gpuCount: 1, secureCloud: true}) { uninterruptablePrice stockStatus } community: lowestPrice(input: {gpuCount: 1, secureCloud: false}) { uninterruptablePrice stockStatus } } }`,
                }),
              }
            )
          ),
          at
        ),
      }),
    },
    ...publicPricingSources(),
    ...expandedSources(),
    ...additionalPricingSources(),
    ...providerFeedSources(),
    ...providerRateCardSources(),
    ...newProviderSources(),
    ...globalProviderSources().filter(
      source =>
        !["inferencekey", "poxif"].includes(source.id) ||
        process.env.COLLECTOR_ENABLE_FX === "1"
    ),
  ];
}
