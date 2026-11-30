import type http from 'node:http';

type SseClient = {
  id: number;
  res: http.ServerResponse;
};

export type BusEvent =
  | { type: 'task'; project_id: string | null; task_id: string }
  | { type: 'shot'; project_id: string; chapter_id: string; shot_id: string }
  | { type: 'node'; project_id: string; canvas_id: string; node_id: string }
  | { type: 'asset'; project_id: string; asset_id: string }
  | { type: 'project'; project_id: string }
  | { type: 'toast'; project_id: string | null; message: string; tone: 'ok' | 'warn' | 'err' | 'info' };

let seq = 0;
const clients = new Set<SseClient>();

export function subscribeSse(res: http.ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  const client: SseClient = { id: ++seq, res };
  clients.add(client);
  const ping = setInterval(() => {
    try {
      res.write(`event: ping\ndata: ${Date.now()}\n\n`);
    } catch {
      /* closed */
    }
  }, 15000);
  res.on('close', () => {
    clearInterval(ping);
    clients.delete(client);
  });
}

export function publish(event: BusEvent): void {
  const payload = `event: message\ndata: ${JSON.stringify(event)}\n\n`;
  for (const client of clients) {
    try {
      client.res.write(payload);
    } catch {
      clients.delete(client);
    }
  }
}

export function sseClientCount(): number {
  return clients.size;
}
