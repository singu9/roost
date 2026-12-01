import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [preact(), cloudflare({ viteEnvironment: { name: "worker" }, remoteBindings: false })],
  environments: {
    worker: {
      build: {
        sourcemap: true,
      },
    },
  },
  build: {
    target: "es2022",
  },
  // Vite's own CORS middleware answers every OPTIONS request itself, which would hide the Worker's
  // WebDAV OPTIONS response (DAV / Allow headers) in local dev and preview. The Worker handles CORS.
  server: {
    port: 5173,
    cors: false,
  },
  preview: {
    cors: false,
  },
});
