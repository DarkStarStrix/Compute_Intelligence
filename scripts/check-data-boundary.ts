import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dataDirectories = [
  ".data/",
  "client/public/data/",
  "mcp/.data/",
  "work/",
];

export function checkDataBoundary(directory = process.cwd()) {
  // Inspect the index, not ignore rules: force-added data must also fail.
  const tracked = execFileSync("git", ["ls-files", "-z"], {
    cwd: directory,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  }).split("\0");
  const forbidden = tracked.filter(file =>
    dataDirectories.some(prefix => file.toLowerCase().startsWith(prefix))
  );
  if (forbidden.length)
    throw new Error(
      `Collector data belongs in R2, never Git. Remove these paths from the index: ${JSON.stringify(forbidden)}`
    );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    checkDataBoundary();
    console.log("Data boundary verified: no collector data is tracked in Git.");
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Data boundary failed"
    );
    process.exitCode = 1;
  }
}
