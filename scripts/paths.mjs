import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const servicesDir = path.join(root, "services");
export const venvDir = path.join(servicesDir, ".venv");
// Must match the lookup in src-tauri/src/source/youtube.rs.
export const venvPython =
  process.platform === "win32"
    ? path.join(venvDir, "Scripts", "python.exe")
    : path.join(venvDir, "bin", "python");
