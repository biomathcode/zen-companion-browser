import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist-renderer",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        chrome: resolve(__dirname, "chrome.html"),
        companion: resolve(__dirname, "companion.html"),
        drawer: resolve(__dirname, "drawer.html"),
        welcome: resolve(__dirname, "welcome.html"),
      },
    },
  },
});
