// Bundles the app into dist/ with esbuild.
//   node build.mjs              -> talks to the API on the same origin (Docker)
//   node build.mjs --demo       -> backend simulated in the browser (GitHub Pages)
//   node build.mjs --serve      -> dev server on :5173, API expected on :8000
import * as esbuild from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

const serve = process.argv.includes("--serve");
const demo = process.argv.includes("--demo");
const api = demo ? "demo" : process.env.BRIO_API ?? (serve ? "http://localhost:8000" : "");

mkdirSync("dist", { recursive: true });
copyFileSync("index.html", "dist/index.html");

const options = {
  entryPoints: { app: "src/main.tsx" },
  outdir: "dist",
  bundle: true,
  minify: !serve,
  sourcemap: serve,
  target: "es2020",
  jsx: "automatic",
  define: { BRIO_API: JSON.stringify(api), "process.env.NODE_ENV": JSON.stringify(serve ? "development" : "production") },
  logLevel: "info",
};

if (serve) {
  const ctx = await esbuild.context(options);
  await ctx.serve({ servedir: "dist", port: 5173 });
  console.log(`dev server: http://localhost:5173  (API: ${api})`);
} else {
  await esbuild.build(options);
}
