/**
 * 叙光 Studio · 桌面客户端主进程
 *
 * 形态：Electron 绿色版。主进程负责
 *   1. 用内置 node.exe 拉起本地 API 服务（server/index.ts）
 *   2. 等服务 /api/health 就绪后，用窗口加载 http://127.0.0.1:<PORT>
 *   3. 提供菜单 / 托盘 / 单实例 / 退出时回收服务进程
 *
 * 环境变量：
 *   AIGC_PORT            端口，默认 4317
 *   AIGC_DATA_DIR        数据目录，默认 <exe 所在目录>/data
 *   AIGC_NODE            dev 模式下指定的 node 可执行文件
 *   AIGC_DESKTOP_SMOKE   设为 1 时只做“起服务 + 等健康 + 退出”，用于无人值守自检
 */
const { app, BrowserWindow, Menu, Tray, dialog, nativeImage, shell } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const PORT = Number(process.env.AIGC_PORT || 4317);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const SMOKE = process.env.AIGC_DESKTOP_SMOKE === '1';
const isDev = !app.isPackaged;

/** 打包后：resources/app；开发时：仓库根目录 */
const APP_ROOT = isDev ? path.join(__dirname, '..') : path.join(process.resourcesPath, 'app');
const SERVER_ENTRY = path.join(APP_ROOT, 'server', 'index.ts');
const DATA_DIR = process.env.AIGC_DATA_DIR
  ? path.resolve(process.env.AIGC_DATA_DIR)
  : isDev
    ? path.join(APP_ROOT, 'data')
    : path.join(path.dirname(process.execPath), 'data');
const ICON_PATH = path.join(APP_ROOT, 'icon.png');
const LOG_PATH = path.join(DATA_DIR, 'logs', 'desktop.log');

let serverProcess = null;
let mainWindow = null;
let tray = null;
let quitting = false;

function log(line) {
  const text = `[${new Date().toISOString()}] ${line}\n`;
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.appendFileSync(LOG_PATH, text, 'utf8');
  } catch {
    /* 日志失败不影响启动 */
  }
  if (SMOKE || isDev) process.stdout.write(text);
}

function nodeBinary() {
  const bundled = path.join(APP_ROOT, 'node.exe');
  if (fs.existsSync(bundled)) return bundled;
  return process.env.AIGC_NODE || 'node';
}

function pingHealth(timeoutMs = 900) {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/health`, { timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(Boolean(body && body.ok));
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForHealth(totalMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < totalMs) {
    if (await pingHealth()) return true;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  return false;
}

function startServer() {
  if (!fs.existsSync(SERVER_ENTRY)) {
    log(`找不到服务入口：${SERVER_ENTRY}`);
    return false;
  }
  const bin = nodeBinary();
  log(`启动服务：${bin} ${SERVER_ENTRY} (data=${DATA_DIR})`);
  serverProcess = spawn(bin, [SERVER_ENTRY], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      AIGC_DATA_DIR: DATA_DIR,
      PORT: String(PORT),
      NODE_ENV: 'production',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  serverProcess.stdout.on('data', (chunk) => log(`[server] ${String(chunk).trimEnd()}`));
  serverProcess.stderr.on('data', (chunk) => log(`[server:err] ${String(chunk).trimEnd()}`));
  serverProcess.on('exit', (code, signal) => {
    log(`服务进程退出 code=${code} signal=${signal}`);
    serverProcess = null;
    if (!quitting && !SMOKE) {
      dialog.showMessageBox({
        type: 'error',
        title: '服务已停止',
        message: '叙光 Studio 的本地服务意外退出。',
        detail: `日志：${LOG_PATH}\n\n点「重新启动」会重启应用。`,
        buttons: ['重新启动', '退出'],
        defaultId: 0,
      }).then((result) => {
        if (result.response === 0) {
          app.relaunch();
          app.exit(0);
        } else {
          app.quit();
        }
      });
    }
  });
  return true;
}

function stopServer() {
  if (!serverProcess) return;
  const pid = serverProcess.pid;
  serverProcess = null;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch (err) {
    log(`结束服务进程失败：${err.message}`);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#0b0b10',
    title: '叙光 Studio',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    show: false,
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.loadURL(BASE_URL);
}

function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: '文件',
        submenu: [
          { label: '打开数据目录', click: () => shell.openPath(DATA_DIR) },
          { label: '打开日志', click: () => shell.openPath(LOG_PATH) },
          { type: 'separator' },
          { label: '退出', role: 'quit' },
        ],
      },
      {
        label: '视图',
        submenu: [
          { role: 'reload', label: '重新加载' },
          { role: 'toggleDevTools', label: '开发者工具' },
          { type: 'separator' },
          { role: 'resetZoom', label: '实际大小' },
          { role: 'zoomIn', label: '放大' },
          { role: 'zoomOut', label: '缩小' },
          { type: 'separator' },
          { role: 'togglefullscreen', label: '全屏' },
        ],
      },
      {
        label: '帮助',
        submenu: [
          { label: '项目主页', click: () => shell.openExternal('https://github.com/YabaoziOffcial/AIGC-MGRTool') },
          { label: `版本 ${app.getVersion()}`, enabled: false },
        ],
      },
    ]),
  );
}

function createTray() {
  if (!fs.existsSync(ICON_PATH)) return;
  try {
    const image = nativeImage.createFromPath(ICON_PATH);
    tray = new Tray(image.resize({ width: 16, height: 16 }));
    tray.setToolTip('叙光 Studio');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示窗口', click: () => (mainWindow ? mainWindow.show() : createWindow()) },
        { label: '打开数据目录', click: () => shell.openPath(DATA_DIR) },
        { type: 'separator' },
        { label: '退出', click: () => app.quit() },
      ]),
    );
    tray.on('click', () => (mainWindow ? mainWindow.show() : createWindow()));
  } catch (err) {
    log(`托盘创建失败：${err.message}`);
  }
}

async function boot() {
  if (isDev) log('桌面壳运行在开发模式（未打包）');
  const alreadyRunning = await pingHealth();
  if (!alreadyRunning) {
    if (!startServer()) {
      if (!SMOKE) {
        dialog.showMessageBox({
          type: 'error',
          title: '缺少服务文件',
          message: '客户端文件不完整，找不到 server/index.ts。',
          detail: '请重新解压完整的客户端压缩包。',
        }).finally(() => app.quit());
      }
      return;
    }
  } else {
    log('检测到已有服务在运行，直接复用');
  }

  const ready = await waitForHealth();
  if (!ready) {
    if (SMOKE) {
      log('SMOKE FAILED: 服务未就绪');
      app.exit(1);
      return;
    }
    const choice = await dialog.showMessageBox({
      type: 'error',
      title: '启动超时',
      message: '本地服务 60 秒内没有就绪。',
      detail: `日志：${LOG_PATH}`,
      buttons: ['打开日志', '退出'],
      defaultId: 0,
    });
    if (choice.response === 0) shell.openPath(LOG_PATH);
    app.quit();
    return;
  }

  log('服务已就绪');
  if (SMOKE) {
    log('SMOKE OK');
    app.exit(0);
    return;
  }

  buildMenu();
  createTray();
  createWindow();
}

if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(boot);

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  app.on('before-quit', () => {
    quitting = true;
    stopServer();
  });

  process.on('exit', stopServer);
}
