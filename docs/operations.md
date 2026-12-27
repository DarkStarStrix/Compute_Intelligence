# Operations and deployment

> Data publication is independent of Pages deployment. See [data storage](data-storage.md) for storage contracts, local setup and the rollout checklist.

## Scheduled collection and publication

The collector workflow schedules one run at minute **38** of each hour. It restores the last checksum-verified private state, reuses the existing provider adapters, and publishes data to the separate R2-backed service. It does not commit snapshots or rebuild the website.

The Cloudflare backup checks at minute **42** each hour and dispatches `collect.yml` if the primary slot has no successful or active run. The overdue threshold is **90 minutes**; provider quotes still become stale after **two hours**. The backup depends on GitHub accepting the dispatch and is not an independent collector.

The backup keeps its existing repository-scoped `GITHUB_ACTIONS_TOKEN` with Actions read/write access. The new collector needs a public `DATA_API_URL` repository variable and a server-side `DATA_PUBLISH_TOKEN` secret. Keep these configured for the production collector. The publication token can access the data Worker only, not the Cloudflare account.

The visible app checks a small revision marker every minute and on focus. An unchanged revision avoids downloading the full catalog but still recomputes stale availability. **Refresh** downloads the current catalog immediately; it does not execute provider collection.

## Failure and freshness behavior

Successful provider refreshes replace that provider's listings. Failed GPU and compute refreshes retain their original timestamps; failed refreshes do not invent history or stock reports. Malformed previous state stops collection. Provider exception strings are not published.

The `Provider and collector QA` pull-request workflow runs type checks, the test suite, and a frontend build without deployment credentials. Its provider-failure tests cover a pricing page refused both directly and by the proxy: the affected provider retains its last verified data while other providers continue refreshing. A passing PR run does not establish that every live provider is reachable; check live collection separately. GitHub branch protection must separately require this check if it should block merging.

The working snapshot and public charts retain a rolling seven-day window. The private archive seeds that entire window and then keeps new/corrected observations and collected evidence in append-only hourly records. Records do not expire just because they leave the chart window. The migration does not recover data already pruned from the current file; older Git commits are left untouched.

Uploads use immutable revision keys and R2-verified SHA-256 checksums. The current pointer advances conditionally only after its manifest, archive, working state and public bundle exist and match sizes/hashes. Competing publishers cannot overwrite each other. A collection-parent receipt prevents a collector from silently publishing over state it did not read. Restore verifies both hash and schema.

Daily cleanup removes redundant serving/checkpoint revisions older than two days. The current generation and its predecessor are protected even during a prolonged outage. Cleanup never deletes `archive/`. Do not add an age-only bucket lifecycle rule that could delete the current checkpoint during an outage.

## GitHub Pages

`pages.yml` deploys the frontend on code pushes or manual request. It runs checks/tests and builds with `VITE_DATA_API_URL` from the public `DATA_API_URL` variable. It has no collection cron or data commits. Only the deploy job has Pages/OIDC write permissions.

The build refuses files in `client/public/data`. Production observations and archives must never return there. Private collector files live under ignored `.data/` during execution. Moving the tracked file does not remove old Git blobs or clones; history cleanup requires a separate verified backup and explicit decision.

## MCP deployment

```sh
pnpm check
pnpm check:mcp
pnpm exec wrangler deploy --config mcp/wrangler.jsonc --env production --dry-run
pnpm deploy:mcp
pnpm smoke:mcp https://compute-intelligence-mcp.allanw-mk.workers.dev/mcp
```

Deployment requires Cloudflare authorization for the intended account. Production and dev environments have separate host allowlists and rate-limit namespaces. `pnpm deploy:mcp:dev` updates only the dev Worker. The public Worker reads its configured data-service feed; collector publications do not require a Worker redeployment.

When introducing converted foreign-currency prices, deploy and verify the MCP version that exposes `fx` provenance and the frontend that displays it before enabling the collector's `COLLECTOR_ENABLE_FX=1` repository variable. The collector excludes the two converted-currency sources until that variable is set, so a scheduled run cannot publish incompatible prices during rollout. Older clients do not understand the converted-price contract and may reject those snapshots. After enabling the variable, run and verify collection. ECB-rate changes can move USD history and pool price-change counts even when a provider's local-currency price has not changed. Turning the variable off later removes those providers from the next snapshot; it does not delete the archive.

`/health` confirms service configuration, not provider freshness. Inspect tool publication/observation timestamps and Cloudflare logs for request failures. The IP quota is approximate and per Cloudflare location, not a hard global resource budget. See [MCP documentation](../mcp/README.md), [security boundaries](../mcp/SECURITY.md), and [verification evidence](../mcp/VERIFICATION.md).

The `Public service health` workflow probes the site shell, the data revision, a real production MCP GPU search, OAuth metadata and a rejected invalid client-registration request every 15 minutes. It fails on an HTTP or MCP tool error, a missing catalog, publications more than two hours old, an MCP snapshot over 90 minutes behind the data service, or OAuth endpoints that return the old registration placeholder. GitHub Actions schedules can be delayed or skipped; a failed run is visible in Actions, and email or other notifications depend on the account's GitHub notification settings. This is not an independent uptime guarantee or a full OAuth token-flow check.

## Optional services

- [Watchlists](../alerts/README.md): background notifications require the separate Worker and browser notification permission. Restock watches require a source that reports stock.
- [Private analytics](../analytics/README.md): separate from collection and watchlists; reporting uses Cloudflare's built-in dashboards. Return-visit identifiers require user opt-in. Custom event delivery requires `ANALYTICS_API_URL` in the Pages build.
- [Project support](monetization.md): public referral, sponsorship and payment-link configuration belongs in `client/src/config/support.ts`. Never include payment secrets or payout details.

See [architecture ownership and failure contracts](../ARCHITECTURE.md) before changing collection or publication behavior.
