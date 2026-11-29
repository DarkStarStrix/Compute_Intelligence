# Pre-rewrite source and observation archive

Private R2 bucket: `compute-intelligence-data`
Prefix: `git-history/pre-rewrite-2026-11-29-verified/`

This archive retains the complete pre-rewrite Git graph, source and historical
`client/public/data/` snapshot bytes, including merged PR refs and release tags.
`inventory.json` maps each distinct snapshot blob to its path and commits.
`r2-manifest.json` records ordered bundle chunks, sizes and SHA-256 digests.

Download each part in manifest order using authorized R2 access. Verify every
part's size and SHA-256, concatenate into `original.bundle`, then verify the
complete bundle SHA-256. Run:

    git clone --mirror original.bundle restored.git
    git --git-dir=restored.git fsck --full --strict
    git --git-dir=restored.git show COMMIT:client/public/data/latest.json > snapshot.json

Use an isolated folder. Do not push this original graph back into the cleaned
repository. The production R2 catalog and archive remain separate from this
historical backup. This directory is private and has no public Worker route.
