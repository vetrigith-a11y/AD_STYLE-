import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// changeOrigin stays false so the API sees the browser's Host header; its CSRF check compares it with Origin.
const target = process.env.ADMIN_API_URL || "http://localhost:5000";
const api = { target, changeOrigin: false };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5174,
    strictPort: true,
    // Reachable from other devices on the same Wi-Fi / Tailscale (not the public internet).
    host: true,
    proxy: {
      "/api": api,
      "/uploads": api,
      "/img": api,
      "/website-files": api,
    },
  },
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          charts: ["recharts"],
          motion: ["framer-motion"],
        },
      },
    },
  },
});
