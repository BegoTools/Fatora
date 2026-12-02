import fs from "node:fs"
import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { inspectAttr } from 'kimi-plugin-inspect-react'

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "./package.json"), "utf8"))

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [...(mode === 'development' ? [inspectAttr()] : []), react()],
  server: {
    port: 3000,
    // Tauri writes locked .dll/.exe files here while Vite is watching. Watching
    // that build output makes `tauri dev` crash on Windows with EBUSY.
    watch: {
      ignored: ['**/src-tauri/target/**'],
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    // A manifest makes lazy-route and vendor-chunk relationships inspectable in
    // CI without changing Tauri's relative-asset loading behaviour.
    manifest: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep large, feature-specific libraries out of the application entry
          // chunk. This preserves Vite's dynamic page imports and is compatible
          // with Tauri's locally served, relative asset paths.
          if (id.includes('node_modules/pdfjs-dist')) return 'pdf';
          if (id.includes('node_modules/jspdf')) return 'pdf';
          if (id.includes('node_modules/xlsx')) return 'xlsx';
          if (id.includes('node_modules/recharts')) return 'charts';

          if (id.includes('node_modules/react-dom') ||
              id.includes('node_modules/react-router') ||
              id.includes('node_modules/react/')) return 'react-vendor';

          if (id.includes('node_modules/@radix-ui/')) return 'radix-vendor';

          if (id.includes('node_modules/i18next') ||
              id.includes('node_modules/react-i18next')) return 'i18n';
        },
      },
    },
  },
}));
