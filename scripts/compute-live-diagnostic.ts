import { parseCloudTpu } from "./compute-feeds";

const url = "https://cloud.google.com/tpu/pricing";
try {
  const response = await fetch(url, {
    headers: { Accept: "text/html", "User-Agent": "gpu-price-tracker/2.0 (public pricing collector)" },
    signal: AbortSignal.timeout(20_000),
  });
  console.log("Google TPU response:", response.status, response.headers.get("content-type"));
  const html = await response.text();
  console.log("Google TPU body bytes:", Buffer.byteLength(html));
  console.log("Google TPU parsed rates:", parseCloudTpu(html).length);
} catch (error) {
  console.log("Google TPU diagnostic:", error instanceof Error ? `${error.name}: ${error.message}` : "unknown error");
}
