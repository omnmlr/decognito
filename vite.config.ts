import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  build: { license: { fileName: "third-party-notices.txt" } },
  server: {
    proxy: {
      "/api": { target: "http://127.0.0.1:3101" },
    },
  },
});
