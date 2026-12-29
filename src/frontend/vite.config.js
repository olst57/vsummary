import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@src": path.resolve(import.meta.dirname, "src"),
      "@workspace": path.resolve(import.meta.dirname, "packages/workspace-ui/src"),
      "@alpha03123/vsummary-workspace-ui/styles.css": path.resolve(import.meta.dirname, "packages/workspace-ui/src/styles.css"),
      "@alpha03123/vsummary-workspace-ui": path.resolve(import.meta.dirname, "packages/workspace-ui/src/index.jsx"),
      "@testing-library/react": path.resolve(import.meta.dirname, "node_modules/@testing-library/react"),
      react: path.resolve(import.meta.dirname, "node_modules/react"),
      "react-dom": path.resolve(import.meta.dirname, "node_modules/react-dom"),
      "markmap-view": path.resolve(import.meta.dirname, "node_modules/markmap-view"),
      d3: path.resolve(import.meta.dirname, "node_modules/d3"),
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-markdown",
              test: /node_modules[\\/].*(?:react-markdown|remark-gfm|remark-|rehype-|unified|micromark|mdast|hast|unist|vfile)/,
              priority: 30,
            },
            {
              name: "vendor-motion",
              test: /node_modules[\\/].*framer-motion/,
              priority: 20,
            },
            {
              name: "vendor-icons",
              test: /node_modules[\\/].*lucide-react/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
    fs: {
      allow: [path.resolve(import.meta.dirname, "../..")],
    },
    proxy: {
      "/api": {
        target: process.env.VSUMMARY_API_URL ?? "http://127.0.0.1:8001",
        changeOrigin: true,
      },
      "/mcp": {
        target: process.env.VSUMMARY_API_URL ?? "http://127.0.0.1:8001",
        changeOrigin: true,
      },
    },
  },
  test: {
    alias: {
      "@workspace": path.resolve(import.meta.dirname, "packages/workspace-ui/src"),
      "@alpha03123/vsummary-workspace-ui": path.resolve(import.meta.dirname, "packages/workspace-ui/src/index.jsx"),
    },
    environment: "jsdom",
    globals: true,
    include: ["../../tests/frontend/**/*.{test,spec}.{js,jsx,ts,tsx}"],
    setupFiles: "./src/testing/setupTests.js",
  },
});
