import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({base: './', plugins: [react()], server: {
  host: '127.0.0.1', port: 5178, strictPort: true,
  proxy: {'/rpc': {target:'http://127.0.0.1:5179',changeOrigin:true}}
}});
