// Runs the project's Python (services/.venv) from the services/ folder,
// forwarding all arguments. Used by the npm scripts.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { servicesDir, venvPython } from "./paths.mjs";

if (!existsSync(venvPython)) {
  console.error("Python environment not set up. Run: npm run setup:python");
  process.exit(1);
}
const result = spawnSync(venvPython, process.argv.slice(2), { cwd: servicesDir, stdio: "inherit" });
process.exit(result.status ?? 1);
