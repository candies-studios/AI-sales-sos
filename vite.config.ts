import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  // GitHub Pages serves the app from /<repo-name>/ — set VITE_BASE=/AI-sales-sos/ when building for Pages.
  base: process.env.VITE_BASE ?? "/",
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "@shared": path.resolve(__dirname, "supabase/functions/_shared/lib"),
    },
  },
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
} as never);
