import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // forward /api/* to the Express server in ../cloud_server during development
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
})
