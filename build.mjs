// Planet Signals — standalone static build.
//
// Bundles the React client (Bun) and compiles the Tailwind v4
// stylesheet (@tailwindcss/cli) into ./assets/, which GitHub Pages
// serves as-is alongside index.html. No server code: every live
// source is fetched by the browser at runtime (see src/api.ts).

import { spawnSync } from "node:child_process";

const js = await Bun.build({
  entrypoints: ["./src/main.tsx"],
  outdir: "./assets",
  naming: "index.[ext]",
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
if (!js.success) {
  for (const log of js.logs) console.error(log);
  process.exit(1);
}
console.log("JS bundle:", js.outputs.map((o) => `${o.path} (${o.size} bytes)`).join(", "));

const css = spawnSync(
  "./node_modules/.bin/tailwindcss",
  [
    "-i", "./src/theme.css",
    "-o", "./assets/index.css",
    "--minify",
  ],
  { stdio: "inherit" },
);
if (css.status !== 0) process.exit(css.status ?? 1);
console.log("CSS compiled: assets/index.css");
