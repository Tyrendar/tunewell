import { invoke } from "@tauri-apps/api/core";

let names: Promise<Map<string, string>> | null = null;

/** Display name of a music source ("YouTube Music"); falls back to its id. */
export async function sourceName(sourceId: string): Promise<string> {
  names ??= invoke<{ id: string; name: string }>("source_info")
    .then((info) => new Map([[info.id, info.name]]))
    .catch(() => {
      names = null; // try again next time
      return new Map<string, string>();
    });
  return (await names).get(sourceId) ?? sourceId;
}
