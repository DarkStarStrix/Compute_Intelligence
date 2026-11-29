import { projectUrls } from "./shared/project";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const githubPages = process.env.GITHUB_PAGES === "true";
const base = githubPages
  ? projectUrls(process.env.GITHUB_REPOSITORY).base
  : "/";

export default defineConfig(({ mode, command }) => {
  const env = { ...loadEnv(mode, path.resolve("client")), ...process.env };
  const dataOrigin = env.VITE_DATA_API_URL;
  if (command === "build" && !dataOrigin)
    throw new Error(
      "VITE_DATA_API_URL is required; data is never bundled into Pages"
    );
  return {
    define: {
      "import.meta.env.VITE_APP_VERSION": JSON.stringify(
        JSON.parse(
          readFileSync(new URL("./package.json", import.meta.url), "utf8")
        ).version
      ),
    },
    plugins: [
      {
        name: "reject-public-data",
        configResolved() {
          const publicData = path.resolve("client/public/data");
          if (existsSync(publicData) && readdirSync(publicData).length)
            throw new Error(
              "Private data must not be placed in client/public/data"
            );
        },
      },
      react(),
      tailwindcss(),
      githubPages && {
        name: "pages-web-analytics",
        apply: "build",
        transformIndexHtml: {
          order: "post",
          handler: () => [
            {
              tag: "script",
              attrs: {
                type: "module",
                async: true,
                fetchpriority: "low",
                src: "https://static.cloudflareinsights.com/beacon.min.js",
                // Cloudflare's public site identifier for darkstarstrix.github.io.
                "data-cf-beacon": JSON.stringify({
                  token: "6d76c7f472a543989c6f58f012fc5ecc",
                }),
              },
              injectTo: "body",
            },
          ],
        },
      },
    ],
    root: "client",
    base,
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "client/src"),
        "@shared": path.resolve(import.meta.dirname, "shared"),
      },
    },
    build: { outDir: "../dist", emptyOutDir: true },
    server: { host: "127.0.0.1" },
  };
});
