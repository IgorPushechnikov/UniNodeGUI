import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

// Подписчик автообновления — только в dev-сборке (npm run dev задаёт
// VITE_DEV_RELOAD=1): страница перезагружается по SSE-событию сервера
// после пересборки v1/dist. В обычной сборке ничего не подшивается.
function devReloadPlugin(): Plugin {
  return {
    name: 'dev-reload',
    transformIndexHtml() {
      return [{
        tag: '<script type="module">new EventSource("/api/dev-events").addEventListener("reload", function () { location.reload(); });</script>',
        injectTo: 'head'
      }];
    }
  };
}

// Сборка интерфейса v1: два входа, база /v1/, выход в v1/dist.
// Корень — v1: страницы ложатся в dist как index.html и settings.html.
// Алиасы повторяют importmap из v1/index.html и ведут в каталоги вне корня.
export default defineConfig({
  root: 'v1',
  base: '/v1/',
  plugins: process.env.VITE_DEV_RELOAD === '1' ? [devReloadPlugin()] : [],
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, 'shared'),
      '@app': resolve(import.meta.dirname, 'v1/app')
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'v1/index.html'),
        settings: resolve(import.meta.dirname, 'v1/settings.html')
      }
    }
  }
});
