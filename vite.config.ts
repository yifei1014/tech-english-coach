import { defineConfig } from 'vite';
import { memoryBridgePlugin } from './server/memoryBridgePlugin';

export default defineConfig({
  base: './',
  plugins: [memoryBridgePlugin()],
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  preview: {
    host: '0.0.0.0',
    port: 5173,
  },
});
