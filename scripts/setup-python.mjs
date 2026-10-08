// Creates services/.venv and installs the Python service's dependencies.
// Safe to re-run: it reuses the venv and brings packages to the pinned versions.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { servicesDir, venvDir, venvPython } from "./paths.mjs";

const MIN = [3, 10];
const candidates =
  process.platform === "win32" ? [["py", ["-3"]], ["python", []]] : [["python3", []], ["python", []]];

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { stdio: "inherit", ...opts });
}

function findPython() {
  for (const [cmd, pre] of candidates) {
    const probe = spawnSync(cmd, [...pre, "-c", `import sys; print(sys.version_info[:2] >= (${MIN}))`], {
      encoding: "utf8",
    });
    if (probe.status === 0 && probe.stdout.trim() === "True") return [cmd, pre];
  }
  return null;
}

if (!existsSync(venvPython)) {
  const python = findPython();
  if (!python) {
    console.error(`Python ${MIN.join(".")}+ not found. Install it from python.org and re-run.`);
    process.exit(1);
  }
  console.log(`Creating ${path.relative(process.cwd(), venvDir)} ...`);
  if (run(python[0], [...python[1], "-m", "venv", venvDir]).status !== 0) process.exit(1);
}

console.log("Installing Python dependencies ...");
const pip = run(venvPython, ["-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", "requirements-dev.txt"], {
  cwd: servicesDir,
});
if (pip.status !== 0) process.exit(1);
console.log("Python environment ready.");
