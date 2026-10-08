import { tauriSource } from "./tauriSource";
import type { MusicSource } from "./types";

export * from "./types";

/** The music source the UI uses. */
export const musicSource: MusicSource = tauriSource;
