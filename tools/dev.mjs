import { spawn } from 'node:child_process';

// Разработка: сборка vite в режиме наблюдения плюс сервер. Оба процесса живут,
// пока жив скрипт; падение любого уводит и второй.
const watch = spawn('npx', ['vite', 'build', '--watch'], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, VITE_DEV_RELOAD: '1' }
});
const server = spawn('node', ['tools/serve.mjs'], { stdio: 'inherit' });

const stop = () => {
  watch.kill();
  server.kill();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
watch.on('exit', (code) => { server.kill(); process.exitCode = code ?? 1; });
server.on('exit', (code) => { watch.kill(); process.exitCode = code ?? 1; });
