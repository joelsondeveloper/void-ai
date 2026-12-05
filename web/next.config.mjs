import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// Files the API reads at run time. The Next folder is web/, the code is in src/: paths are relative to web/.
const runtimeFiles = [
  "../src/conversation/personality.md",
  "../src/web/preview-worker.mjs",
  "../src/web/preview-frame.mjs",
  "../migrations/postgres/*.sql",
  // The component preview is bundled on demand with esbuild: its binary and what the two entry files import.
  "../node_modules/esbuild/**",
  "../node_modules/@esbuild/**",
  "../node_modules/react/**",
  "../node_modules/react-dom/**",
  "../node_modules/react-reconciler/**",
  "../node_modules/scheduler/**",
];

/** @type {import("next").NextConfig} */
const config = {
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: ["esbuild"],
  outputFileTracingRoot: root,
  outputFileTracingIncludes: { "/api/\\[...path\\]": runtimeFiles },
  experimental: {
    externalDir: true,
    // src/ imports its own files as ".js", as TypeScript compiles them.
    extensionAlias: { ".js": [".ts", ".tsx", ".js"], ".mjs": [".mts", ".mjs"] },
  },
};

export default config;
