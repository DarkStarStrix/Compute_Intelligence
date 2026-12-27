import { afterEach, expect, it, vi } from "vitest";
import { sources } from "./providers";

afterEach(() => vi.unstubAllEnvs());
it("keeps converted-price feeds disabled until consumers are upgraded", () => {
  vi.stubEnv("COLLECTOR_ENABLE_FX", "");
  let ids = sources().map(s => s.id);
  expect(ids).toContain("gogpu");
  expect(ids).not.toContain("inferencekey");
  expect(ids).not.toContain("poxif");
  vi.stubEnv("COLLECTOR_ENABLE_FX", "1");
  ids = sources().map(s => s.id);
  expect(ids).toContain("inferencekey");
  expect(ids).toContain("poxif");
});
