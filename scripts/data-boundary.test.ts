import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDataBoundary } from "./check-data-boundary";

describe("collector Git boundary", () => {
  it("allows ignored working data but rejects force-added snapshots and evidence", () => {
    const directory = mkdtempSync(join(tmpdir(), "compute-git-boundary-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: directory, stdio: "pipe" });
    try {
      git("init", "--quiet");
      writeFileSync(
        join(directory, ".gitignore"),
        ".data/\nclient/public/data/\nmcp/.data/\nwork/\n"
      );
      for (const path of [
        ".data/latest.json",
        ".data/latest.json.parent.json",
        "client/public/data/latest.json",
        "client/public/data/mcp/history/a.json",
        "mcp/.data/catalog.json",
        "work/provider-evidence/provider.json",
      ]) {
        const file = join(directory, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "{}");
        expect(() => checkDataBoundary(directory)).not.toThrow();
        git("add", "--force", "--", path);
        expect(() => checkDataBoundary(directory)).toThrow("never Git");
        git("rm", "--cached", "--", path);
      }
      mkdirSync(join(directory, "scripts/fixtures"), { recursive: true });
      writeFileSync(join(directory, "scripts/fixtures/provider.json"), "{}");
      git("add", "scripts/fixtures/provider.json");
      expect(() => checkDataBoundary(directory)).not.toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps collection read-only on GitHub and stages snapshots outside checkout", () => {
    const workflow = readFileSync(
      new URL("../.github/workflows/collect.yml", import.meta.url),
      "utf8"
    );
    expect(
      workflow.match(/^\s+contents:\s*\S+/gm)?.map(line => line.trim())
    ).toEqual(["contents: read"]);
    expect(workflow).not.toMatch(
      /permissions:\s*write-all|\b(?:GH_TOKEN|GITHUB_TOKEN|GITHUB_ACTIONS_TOKEN|token):/
    );
    expect(workflow).toMatch(/persist-credentials: false/);
    expect(workflow).toContain(
      "SNAPSHOT_FILE=%s/compute-intelligence/latest.json"
    );
    expect(workflow).toContain('"$RUNNER_TEMP" >> "$GITHUB_ENV"');
    expect(workflow).toContain('cron: "38 * * * *"');
    expect(workflow).toContain("pnpm data:restore");
    expect(workflow).toContain("pnpm data:publish");
    expect(workflow).not.toMatch(
      /\bgit\s+(?:add|commit|push)\b|actions\/upload-artifact/
    );
    expect(workflow).toContain("git diff --cached --exit-code");
  });
});
