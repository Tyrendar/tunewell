/**
 * Whether this build contains the equalizer (Android's only): set by vite.config.ts from the
 * platform the Tauri CLI builds for. Written into the code as true or false, so the Windows
 * build leaves the equalizer out entirely.
 */
declare const __EQUALIZER__: boolean;
