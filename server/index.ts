import { closeAllDbs, purgeDeletedProjects } from './db.ts';
import { createServer } from './http.ts';
import { logLine } from './logger.ts';
import { SERVER_HOST, SERVER_PORT } from './config.ts';
import { registerAssetRoutes } from './api/assets.ts';
import { registerAgentRoutes } from './api/agent.ts';
import { registerCanvasRoutes } from './api/canvas.ts';
import { registerProjectRoutes } from './api/projects.ts';
import { registerStoryboardRoutes } from './api/storyboard.ts';
import { ensureDemoProject, registerSystemRoutes } from './api/system.ts';
import { startTaskEngine, stopTaskEngine } from './tasks.ts';

registerSystemRoutes();
registerProjectRoutes();
registerStoryboardRoutes();
registerAssetRoutes();
registerAgentRoutes();
registerCanvasRoutes();

purgeDeletedProjects();
ensureDemoProject();
startTaskEngine();

const server = createServer();

server.listen(SERVER_PORT, SERVER_HOST, () => {
  logLine('info', 'boot', `叙光 Studio 服务已启动：http://${SERVER_HOST}:${SERVER_PORT}`);
  console.log(`\n  叙光 Studio · 本地 AIGC 短剧制片台\n  API      http://${SERVER_HOST}:${SERVER_PORT}/api/health\n  开发前端 http://127.0.0.1:5199\n`);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logLine('info', 'boot', `收到 ${signal}，正在关闭…`);
  stopTaskEngine();
  server.close(() => {
    closeAllDbs();
    process.exit(0);
  });
  setTimeout(() => {
    closeAllDbs();
    process.exit(0);
  }, 2500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  logLine('error', 'process', err.stack ?? String(err));
});
process.on('unhandledRejection', (err) => {
  logLine('error', 'process', String(err));
});
