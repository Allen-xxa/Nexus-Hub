import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss()],
  clearScreen: false,
  build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'lunar-javascript', test: /[\\/]lunar-javascript[\\/]/ }] } } } },
  server: { watch: { ignored: ['**/src-tauri/**', '**/*.log'] } },
});
