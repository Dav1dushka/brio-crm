// Bundles test/*.test.ts with esbuild and runs them with Node's built-in test runner. No extra dependencies.
import * as esbuild from "esbuild";
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";

const out = "test/.build";
rmSync(out, { recursive: true, force: true });
const entryPoints = readdirSync("test").filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`);
await esbuild.build({
  entryPoints, outdir: out, bundle: true, platform: "node", format: "esm", outExtension: { ".js": ".mjs" },
  define: { BRIO_API: '"demo"' }, logLevel: "warning",
});
const files = readdirSync(out).map((f) => `${out}/${f}`);
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(result.status ?? 1);
