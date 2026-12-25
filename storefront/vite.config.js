import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Images and 3D models live in public/assets (served as /assets/...).
// The bundled JS/CSS go to dist/static so they never mix with those files.
export default defineConfig({
  plugins: [react()],
  build: {
    assetsDir: 'static',
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
        },
      },
    },
  },
})
