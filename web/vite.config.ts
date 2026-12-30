// The one configuration of the build (Vite) and of the unit tests (Vitest). There is no server and no preview
// block: nothing serves the page but the gateway.
import preact from "@preact/preset-vite";
import { defineConfig } from "vitest/config";

export default defineConfig(({ command, mode }) => {
  if (command === "build") {
    if (mode !== "production") throw new Error("the build has one mode, production: not " + mode);
    process.env.NODE_ENV = "production";
  }
  return {
    // Every path of the bundle is relative, so the page works at an origin's root and under a prefix alike.
    base: "./",
    plugins: [preact({ devToolsEnabled: false, prefreshEnabled: false, reactAliasesEnabled: false })],
    build: {
      target: "es2022",
      // No inline script: the page's policy allows none.
      modulePreload: { polyfill: false },
      assetsInlineLimit: 0,
      sourcemap: false,
      rollupOptions: {
        output: {
          entryFileNames: "assets/[name]-[hash].js",
          chunkFileNames: "assets/[name]-[hash].js",
          assetFileNames: "assets/[name]-[hash][extname]",
        },
      },
    },
    test: { environment: "node", include: ["test/**/*.test.ts"], maxWorkers: 4 },
  };
});
