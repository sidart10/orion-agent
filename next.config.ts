import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'export',
  images: {
    unoptimized: true,
  },
  reactCompiler: true,
  experimental: {
    // Rewrite barrel imports to direct per-module imports so dev-webpack (no
    // tree-shaking) doesn't pull the entire package into every importing chunk.
    optimizePackageImports: ['lucide-react', 'recharts'],
  },
  webpack: (config, { dev, webpack }) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@orion/ui': path.resolve(__dirname, 'src/components/ui'),
    };
    // PDF preview (react-pdf → pdfjs-dist/build/pdf.mjs) crashes at module-eval
    // in `next dev` ONLY: "Object.defineProperty called on non-object" (V8) /
    // "Properties can only be defined on Objects" (WKWebView/Tauri). Root cause
    // is an upstream webpack dev bug, NOT pdfjs/react-pdf:
    //   • Next dev forces devtool 'eval-source-map' (next/.../config/blocks/base.js),
    //     applied as an EvalSourceMapDevToolPlugin that wraps each module body in
    //     eval().
    //   • pdf.mjs is itself a webpack-built ESM bundle carrying its own nested
    //     `var __webpack_exports__ = {}` that webpack failed to rename. Inside the
    //     eval() wrapper it SHADOWS Next's outer __webpack_exports__, so
    //     `__webpack_require__.r(__webpack_exports__)` runs against `undefined`.
    //   • Fixed upstream in webpack#20097 ("rename nested webpack export"); not yet
    //     in Next 16.2.x's bundled webpack. pdf.js#20478 closed it as upstream.
    // A non-`eval` devtool sidesteps the shadowing. Next pushes the eval plugin
    // and resets config.devtool=false BEFORE this callback runs, so reassigning
    // the string is both a no-op AND reverted by Next's improper-devtool guard.
    // Instead we strip the eval plugin and add a non-`eval` SourceMapDevToolPlugin
    // directly — this preserves full dev source maps (so the webview debugger
    // still maps to original source) without the eval() wrapper. Dev-only:
    // production (`output: export`) never uses eval-source-map and previews PDFs
    // fine, so this is gated on `dev`. (The prior `type: 'javascript/auto'` rule
    // here was inert — pdf.mjs is real ESM with `export {}`, so webpack still
    // emits the harmony interop.) Remove once Next ships webpack ≥ #20097.
    if (dev) {
      config.plugins = (config.plugins ?? []).filter(
        (p: { constructor?: { name?: string } }) =>
          p?.constructor?.name !== 'EvalSourceMapDevToolPlugin',
      );
      config.plugins.push(
        new webpack.SourceMapDevToolPlugin({
          filename: '[file].map',
          moduleFilenameTemplate: config.output?.devtoolModuleFilenameTemplate,
        }),
      );
    }
    return config;
  },
};

export default nextConfig;
