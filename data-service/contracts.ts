import { z } from "zod";

export const revisionSchema = z
  .string()
  .datetime()
  .refine(value => new Date(value).toISOString() === value);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const size = z.number().int().positive().max(90_000_000);
export const publicPath =
  /^(?:current\.json|history\.json|mcp\/catalog\.json|mcp\/history\/[a-f0-9]{64}\.json)$/;
export const manifestSchema = z
  .object({
    version: z.literal(1),
    generatedAt: revisionSchema,
    parent: revisionSchema.nullable(),
    state: z.object({ sha256: hash, bytes: size }),
    archive: z.object({ sha256: hash, bytes: size }),
    bundle: z.object({ sha256: hash, bytes: size }),
    files: z
      .record(
        z.string().regex(publicPath),
        z.object({
          offset: z.number().int().nonnegative(),
          bytes: size,
          sha256: hash,
        })
      )
      .refine(files =>
        ["current.json", "history.json", "mcp/catalog.json"].every(
          key => key in files
        )
      ),
  })
  .superRefine((value, ctx) => {
    let end = 0;
    for (const file of Object.values(value.files).sort(
      (a, b) => a.offset - b.offset
    )) {
      if (file.offset !== end)
        ctx.addIssue({ code: "custom", message: "Invalid bundle range" });
      end = file.offset + file.bytes;
    }
    if (end !== value.bundle.bytes)
      ctx.addIssue({ code: "custom", message: "Bundle size mismatch" });
  });
export type Manifest = z.infer<typeof manifestSchema>;
export const key = (revision: string, part: string) =>
  `revisions/${revision}/${part}`;
export const archiveKey = (revision: string) => `archive/${revision}.json.gz`;
