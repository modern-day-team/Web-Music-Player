import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    // Naive UI 的组件主题体量较大，单独拆包让业务代码的增量构建与浏览器缓存更友好
    rollupOptions: {
      output: {
        manualChunks: {
          'naive-ui': ['naive-ui'],
          vicons: ['@vicons/ionicons5'],
        },
      },
    },
  },
})
