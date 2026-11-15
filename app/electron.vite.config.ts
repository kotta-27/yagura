import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [
      vue({
        // <webview> is Electron's element, not a Vue component.
        template: { compilerOptions: { isCustomElement: (tag) => tag === 'webview' } },
      }),
    ],
    server: { port: 5350, strictPort: true },
  },
})
