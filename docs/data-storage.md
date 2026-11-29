# Private compute data and the public site

The production data service uses a private R2 bucket, separate from the local emulator. Production publication requires its own secret; the frontend and MCP never receive that credential.

## Ownership and compatibility

The existing collector and shared validators remain authoritative. Storage now owns durability and publication; GitHub Pages owns only the frontend. Public source URLs, observation timestamps, precision, failed-source state, whole-node billing and collector/provider-hourly origins are preserved.

```mermaid
flowchart LR
  Collector[Existing collector · hourly] --> Private[Private R2 state and accumulated archive]
  Private --> Read[Data Worker · public catalog and history views]
  Read --> Pages[GitHub Pages frontend]
  Read --> MCP[Existing five-tool MCP]
```

Public views deliberately retain the website's current functionality. The archive, original packed state and publication credentials are not available through public routes. A future paywall belongs at this read boundary; this implementation does not add payments, accounts or pretend that anonymously displayed data cannot be copied. CORS and per-location IP quotas are not authentication.

## Storage layout

- `archive/<revision>.json.gz`: an initial complete checkpoint, then append-only new/corrected observations, pool changes, current catalog/source metadata and available public-source evidence. Parent revisions connect the archive. Archive records are not automatically expired.
- `revisions/<revision>/state`: gzip-packed collector working state, retaining the existing rolling seven-day window.
- `revisions/<revision>/bundle`: concatenated, independently gzipped public files. One ranged R2 read serves the requested file; the Worker streams the stored gzip bytes directly instead of decompressing/recompressing the entire history.
- `revisions/<revision>/manifest` and `/published`: hashes, byte ranges, revision and parent. A published manifest indicates complete verified storage.
- `current`: a conditionally replaced manifest pointer. A failed or racing commit cannot corrupt the old generation.

A public bundle contains `current.json`, `history.json`, `mcp/catalog.json`, and per-listing MCP history. This preserves the existing shared formats without thousands of object writes per collection. There is no bucket-listing API and no anonymous route to `state`, `latest.json` or `archive`.

Daily cleanup prunes redundant revision objects after two days, protecting current/previous generations. The raw archive remains available to the owner for future longer-range products; the UI still has its existing seven-day controls. Hashes protect correspondence within the trusted publisher/storage boundary, not authenticity against an account owner rewriting everything.

## Local development

Requires Node 22.12+ and the locked pnpm dependencies. Current workspace already has local-only credentials and an actual-data seed. These files must remain ignored:

- `data-service/.dev.vars`: `PUBLISH_TOKEN`, a random 32-byte hex secret.
- `.data/publish.env`: the same secret as `DATA_PUBLISH_TOKEN`, plus `DATA_API_URL=http://127.0.0.1:8792`.
- `client/.env.local`: `VITE_DATA_API_URL=http://127.0.0.1:8792` (public setting).

For another checkout, generate these secrets locally, set file permissions to 0600 and obtain an authoritative packed snapshot from the owner. Do not paste credentials into chat or commit them. An empty data store fails explicitly rather than substituting demo prices.

```sh
# Terminal 1: local R2 only; no remote bucket or account required
pnpm dev:data

# Terminal 2: load the ignored publisher environment without printing it
set -a
. .data/publish.env
set +a
# Bootstrap once using a verified packed owner snapshot
pnpm data:publish /path/to/verified/latest.json

# Subsequent refreshes always restore their actual parent first
pnpm data:restore
pnpm collect
pnpm data:publish

# Terminal 3: site preview
pnpm exec vite --host 127.0.0.1 --port 5177 --strictPort
# Optional local MCP
pnpm dev:mcp
pnpm smoke:mcp http://127.0.0.1:8791/mcp
```

The CLI refuses plaintext non-local data endpoints and follows no redirects with its bearer token. Publishing over an existing generation requires the matching collection-parent receipt produced by the collector. Rerun restore/collection after a conflict; do not force the pointer. Duplicate upload/commit retries are safe at the protocol level.

## Preventing data commits

The hourly collector has `contents: read` permission and checks out source with `persist-credentials: false`. It receives no GitHub write credential and runs no Git add, commit, or push commands. A setup step sets `SNAPSHOT_FILE` under `$RUNNER_TEMP`, outside the checkout; restore, collection, and publication all use that same disposable file. Only the R2 publication persists collected data. Provider evidence remains in the ignored `work/` scratch directory until the runner is discarded.

`pnpm check:data-boundary` rejects staged or tracked files under `.data/`, `client/public/data/`, `mcp/.data/`, and `work/`, even if added with `git add --force`. This guard runs before collection and publication and as part of `pnpm check` for Pages builds. The workflow also checks that collection did not modify or stage tracked source files. Local `.data/` staging remains ignored and supported; recorded test fixtures remain valid source files.

## Verification

```sh
pnpm check
pnpm test
VITE_DATA_API_URL=http://127.0.0.1:8792 pnpm build:pages
```

The runtime smoke test uses a separate clean local R2 persistence directory and port 8793. Start `wrangler dev --config data-service/wrangler.jsonc --ip 127.0.0.1 --port 8793 --persist-to <new-local-test-directory>` and, with the local publisher environment loaded, run:

```sh
DATA_API_URL=http://127.0.0.1:8793 pnpm exec tsx scripts/data-storage-smoke.ts
```

It exercises native R2 checksum rejection, partial uploads, conditional competing commits, rollback rejection, idempotent retries, restoration, pinned generations and anonymous private-route denial. It also rejects a publication collected against a superseded parent.

## Production rollout checklist

1. Review this dev implementation and verify the actual-data preview, restoration and private/public route behavior.
2. Create a private production R2 bucket and production Worker configuration with the intended account, site origin and quotas. Keep bucket public access disabled. Do not repurpose the dev bucket.
3. Set a new Worker publication secret and matching GitHub `DATA_PUBLISH_TOKEN`; configure public `DATA_API_URL`. Never place the token in a `VITE_` variable.
4. Seed the current authoritative snapshot, verify its counts, hashes and restored content, then prove a new collection and publication. Keep the original data recoverable until this passes.
5. Configure MCP, alert delivery, analytics source checks and the refresh backup against the new service and hourly collector workflow. Deploy data service first and verify readiness before changing consumers.
6. Build/deploy Pages and test all tabs and all five MCP tools. Verify the next hourly schedule and backup behavior.
7. Stop data commits and remove the tracked public file as part of the approved source rollout. Existing Git history is deliberately not rewritten here.

Do not remove the old published data as the first migration step. Previously cached frontend assets may still request the old paths; retain a tested transition/redirect path during rollout. Do not delete archived history when retiring redundant public serving generations.

## Observed dev verification — November 29, 2026

- Migrated the actual 52.7 MiB packed snapshot (1,680,147 history points) into local R2, then collected and published a new real provider snapshot without a Pages build or data commit.
- Restored the new working snapshot byte-for-byte; compressed state was 8.16 MiB, incremental archive with source evidence 1.45 MiB, and the ranged public bundle 17.56 MiB for 2,528 views.
- TypeScript and 206 regression tests passed. The native local workerd/R2 smoke passed checksum rejection, incomplete uploads, conditional concurrent commit, rollback, idempotency, pinned history, collection-parent conflict, restoration and archive-preserving scheduled cleanup.
- All five MCP tools passed against the actual newly collected data, including CPU/TPU/sandbox searches.
- Browser checks passed Overview, filtered offers, a two-listing comparison, CPU offers, and Trends with 689 recorded samples in the selected chart. No browser errors were captured.
- The Pages build was 3.8 MiB and contained no data directory or archive.

These observations describe the pre-rollout local verification. Hosted verification is recorded separately below.


## Worker routing

MCP, the refresh backup and analytics use `global_fetch_strictly_public` so their fixed data-service URLs resolve through Cloudflare's public Worker routes. Without this setting, same-account Worker fetches can fail with Cloudflare error 1042. No caller-controlled upstream URL or archive credential is introduced.
