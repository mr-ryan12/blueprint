import { defineConfig } from "vite";

export default defineConfig({
  build: {
    target: "node24",
    rolldownOptions: {
      output: {
        format: "es",
        entryFileNames: "index.js",
      },
    },
  },
});
