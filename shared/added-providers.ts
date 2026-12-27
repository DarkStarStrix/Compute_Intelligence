export const addedProviders = {
  inferencekey: {
    name: "InferenceKey",
    website: "https://inferencekey.com/cloud",
    category: "stable",
    notes:
      "Euro-denominated hourly GPU rates converted to USD using ECB reference rates; provider billing remains in euros.",
  },
  poxif: {
    name: "Poxif",
    website: "https://www.poxif.com/gpu-cloud.html",
    category: "stable",
    notes:
      "Australian GPU rates converted from AUD to USD using ECB reference rates; spot and on-demand differ.",
  },
  gogpu: {
    name: "GoGPU",
    website: "https://www.gogpu.net/vmPrice",
    category: "stable",
    notes:
      "Published GPU machine rates and locations; prices are not a guarantee of capacity.",
  },
  bamboozle: {
    name: "Bamboozle",
    website: "https://bamboozle.me/compute/gpu/",
    category: "stable",
    notes: "Published Dubai GPU VM hourly rates, excluding optional storage.",
  },
  e2e: {
    name: "E2E Networks",
    website: "https://www.e2enetworks.com/gpu-cloud",
    category: "stable",
    notes:
      "India GPU rate card with published USD and INR prices; tax excluded.",
  },
  fluid: {
    name: "Fluid",
    website: "https://fluid.sh/pricing",
    category: "marketplace",
    notes:
      "GPU job rates for Fluid Compute. Jobs use interruptible capacity; sandbox rates differ.",
  },
  salad: {
    name: "SaladCloud",
    website: "https://salad.com/pricing/",
    category: "marketplace",
    notes:
      "Community GPU container rates by priority. Workloads may be interrupted.",
  },
  gpuwerk: {
    name: "GPUwerk",
    website: "https://gpuwerk.com/pricing/",
    category: "stable",
    notes:
      "Published hourly GPU and server prices. Availability is not established by the rate card.",
  },
  neysa: {
    name: "Neysa",
    website: "https://neysa.ai/pricing/",
    category: "stable",
    notes:
      "Starting on-demand GPU rates; confirm configuration and stock with the provider.",
  },
  hostinger: {
    name: "Hostinger",
    website: "https://www.hostinger.com/gpu-hosting",
    category: "stable",
    notes:
      "Starting GPU hosting rates in USD; configuration and regional availability may vary.",
  },
  together: {
    name: "Together AI",
    website: "https://www.together.ai/pricing",
    category: "stable",
    notes:
      "Published on-demand GPU cluster rates. Minimum cluster sizes and availability may vary.",
  },
  sesterce: {
    name: "Sesterce",
    website: "https://cloud.sesterce.com/compute",
    category: "stable",
    notes:
      "Starting hourly rates for GPU configurations on the public compute catalog. Check regional stock and final rates with Sesterce.",
  },
  spheron: {
    name: "Spheron AI",
    website: "https://www.spheron.ai",
    category: "marketplace",
    notes:
      "Public GPU marketplace rates and reported availability. Prices cover the whole VM before normalization.",
  },
  sixtytwo: {
    name: "Sixtytwo",
    website: "https://sixtytwo.ai/capacity",
    category: "marketplace",
    notes:
      "Published lease quotes with a stated term and a flat USD rate per GPU-hour. Confirm capacity and terms with Sixtytwo.",
  },
  voltagegpu: {
    name: "VoltageGPU",
    website: "https://voltagegpu.com",
    category: "marketplace",
    notes:
      "Public snapshot with standard GPU price floors, confidential VM sizes, and dedicated bare metal. Standard machine sizes vary.",
  },
  lium: {
    name: "Lium",
    website: "https://lium.io",
    category: "marketplace",
    notes:
      "Public node feed with separate Secure and Spot rates. Stock reflects free GPUs on each node.",
  },
  "gpu-ai": {
    name: "GPU.ai",
    website: "https://gpu.ai",
    category: "marketplace",
    notes:
      "Public pricing board with instance rates, location, and reported availability.",
  },
  openrelay: {
    name: "OpenRelay",
    website: "https://openrelay.inc",
    category: "marketplace",
    notes:
      "Public per-GPU rates for Community and Verified compute. Check stock with the provider.",
  },
  linode: {
    name: "Akamai Cloud",
    website:
      "https://techdocs.akamai.com/cloud-computing/docs/how-to-choose-a-compute-instance-plan",
    category: "stable",
    notes:
      "Public GPU Linode plan prices. Regional capacity is not reported by the plan API.",
  },
  oracle: {
    name: "Oracle Cloud",
    website: "https://www.oracle.com/cloud/",
    category: "stable",
    notes:
      "USD pay-as-you-go GPU rates from the OCI catalog. Billing configurations vary by shape.",
  },
  azure: {
    name: "Microsoft Azure",
    website: "https://azure.microsoft.com",
    category: "stable",
    notes:
      "USD Linux VM retail prices for selected GPU SKUs and US regions, with Spot where published.",
  },
  thunder: {
    name: "Thunder Compute",
    website: "https://www.thundercompute.com",
    category: "stable",
    notes: "Published single-GPU instance rates, billed by the minute.",
  },
  ovhcloud: {
    name: "OVHcloud",
    website: "https://us.ovhcloud.com",
    category: "stable",
    notes: "GPU instance rates from the US public cloud price list.",
  },
  canopy: {
    name: "Canopy Wave",
    website: "https://www.canopywave.com",
    category: "stable",
    notes: "Public GPU cloud rates with the published instance GPU count.",
  },
  latitude: {
    name: "Latitude.sh",
    website: "https://www.latitude.sh",
    category: "stable",
    notes:
      "Published starting hourly rates for GPU bare-metal plans. Rates may vary by location.",
  },
  denvr: {
    name: "Denvr Dataworks",
    website: "https://www.denvr.com",
    category: "stable",
    notes:
      "Published on-demand GPU and accelerator configurations. Reserved-only configurations are excluded.",
  },
  oblivus: {
    name: "Oblivus",
    website: "https://oblivus.com",
    category: "stable",
    notes:
      "Published USD per-GPU on-demand rates and listed configurations. Check stock with the provider.",
  },
  gcp: {
    name: "Google Cloud",
    website: "https://cloud.google.com",
    category: "stable",
    notes:
      "Compute Engine reference USD rates for accelerator-optimized VM configurations.",
  },
} as const;

export type AddedProviderId = keyof typeof addedProviders;
