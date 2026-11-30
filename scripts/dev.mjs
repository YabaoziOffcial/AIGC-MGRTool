/**
 * 一条命令同时起本地 API 与前端开发服务器。
 * 用法：npm run dev
 */
import { spawn } from 'node:child_process';

const isWin = process.platform === 'win32';
const children = [];
let shuttingDown = false;

function start(name, command, args) {
  const child = spawn(command, args, {
    stdio: 'inherit',
    shell: false,
    env: { ...process.env, FORCE_COLOR: '1' },
  });
  children.push({ name, child });
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    console.log(`[dev] ${name} 退出（code=${code ?? 'null'} signal=${signal ?? 'null'}）`);
    shutdown(code ?? 1);
  });
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('\n  叙光 Studio · 本地开发模式');
console.log('  API   http://127.0.0.1:4317');
console.log('  Web   http://127.0.0.1:5199\n');

start('server', process.execPath, ['server/index.ts']);
start('web', process.execPath, ['node_modules/vite/bin/vite.js', '--port', '5199', '--strictPort']);
