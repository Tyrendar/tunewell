import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Tauri expects a fixed dev port and must not have Vite clear its terminal output.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // `tauri android dev` sets this so a phone/emulator can reach the dev server; unset on desktop.
    host: process.env.TAURI_DEV_HOST || false,
    hmr: process.env.TAURI_DEV_HOST ? { protocol: "ws", host: process.env.TAURI_DEV_HOST, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  define: {
    // The equalizer is Android's: the Windows build leaves it out (src/globals.d.ts). Tests have it.
    __EQUALIZER__: JSON.stringify(process.env.TAURI_ENV_PLATFORM === "android" || !!process.env.VITEST),
  },
  build: {
    // WebView2 on Windows is Chromium-based and always current.
    target: "chrome110",
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
