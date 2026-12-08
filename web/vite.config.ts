import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = "http://localhost:3000"; // your Fastify port

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/shorten": api,
      "/auth": api,
      "/me": api,
    },
  },
});