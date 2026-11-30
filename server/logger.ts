import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir } from './config.ts';

const LOG_DIR = path.join(DATA_DIR, 'logs');

export function logLine(level: 'info' | 'warn' | 'error', scope: string, message: string): void {
  const line = `${new Date().toISOString()} [${level}] [${scope}] ${message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  try {
    ensureDir(LOG_DIR);
    const file = path.join(LOG_DIR, `app-${new Date().toISOString().slice(0, 10)}.log`);
    fs.appendFileSync(file, `${line}\n`, 'utf8');
  } catch {
    /* 日志失败不影响主流程 */
  }
}

export function recentLogLines(limit = 200): string[] {
  try {
    const files = fs
      .readdirSync(LOG_DIR)
      .filter((f) => f.endsWith('.log'))
      .sort()
      .slice(-3);
    const lines: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(path.join(LOG_DIR, file), 'utf8');
      lines.push(...content.split('\n').filter(Boolean));
    }
    return lines.slice(-limit);
  } catch {
    return [];
  }
}

export function logFiles(): { name: string; size: number }[] {
  try {
    return fs
      .readdirSync(LOG_DIR)
      .filter((f) => f.endsWith('.log'))
      .sort()
      .map((name) => ({ name, size: fs.statSync(path.join(LOG_DIR, name)).size }));
  } catch {
    return [];
  }
}

export const LOG_DIR_PATH = LOG_DIR;
