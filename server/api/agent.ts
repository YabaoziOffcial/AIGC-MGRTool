import type { AgentMessage } from '../../shared/types.ts';
import { agentReply, llmReady } from '../agent.ts';
import { getProjectRow } from '../db.ts';
import { getRoute, postRoute } from '../http.ts';
import { ApiError, badRequest } from '../util.ts';

export function registerAgentRoutes(): void {
  getRoute('/api/agent/status', () => ({ mode: llmReady() ? 'llm' : 'rule' }));

  postRoute('/api/projects/:id/agent/chat', async ({ params, body }) => {
    if (!getProjectRow(params.id)) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as { messages?: AgentMessage[]; canvas_id?: string | null; node_id?: string | null };
    if (!Array.isArray(input.messages) || !input.messages.length) throw badRequest('消息不能为空', 'messages');
    const messages: AgentMessage[] = input.messages.slice(-20).map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: String(message.content ?? '').slice(0, 4000),
    }));
    return agentReply(params.id, input.canvas_id ?? null, messages, input.node_id ?? null);
  });
}
