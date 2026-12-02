import { ArrowUp, Bot, Check, Loader2, Maximize2, ShieldQuestion, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AgentAction, AgentMessage, CanvasNode } from '../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { classNames, formatRelative } from '../../lib/format.ts';
import { Modal } from '../../components/ui.tsx';
import { actionDetail, actionLabel } from './AgentPanel.tsx';

const NODE_QUICK = [
  { label: '重新生成', text: '重新生成' },
  { label: '出 3 张', text: '出 3 张' },
  { label: '改成雨夜', text: '提示词改成 雨夜天台，红衣女孩，电影感' },
  { label: '打开详情', text: '打开详情' },
];

export function NodeAgentModal({
  open,
  projectId,
  canvasId,
  node,
  onClose,
  onAction,
  onOpenDetails,
}: {
  open: boolean;
  projectId: string;
  canvasId: string | null;
  node: CanvasNode | null;
  onClose: () => void;
  onAction: (action: AgentAction) => Promise<unknown>;
  onOpenDetails: () => void;
}) {
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'llm' | 'rule'>('rule');
  const [pending, setPending] = useState<AgentAction[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !node) return;
    const prompt = (() => {
      try {
        const data = JSON.parse(node.data_json || '{}') as { prompt?: string; text?: string };
        return data.prompt ?? data.text ?? '';
      } catch {
        return '';
      }
    })();
    setMessages([
      {
        role: 'assistant',
        content: `正在和「${node.title ?? '未命名节点'}」对话。\n这是 ${node.type} 节点，当前${node.status === 'done' ? '已生成' : node.status === 'failed' ? '生成失败' : node.status === 'running' ? '生成中' : '未执行'}${node.versions?.length ? `，有 ${node.versions.length} 个版本` : ''}。\n${prompt ? `提示词：${prompt.slice(0, 120)}` : '还没有提示词。'}\n\n可以直接说：重新生成 / 提示词改成… / 出 3 张 / 删除 / 打开详情。`,
      },
    ]);
    setPending(null);
    setInput('');
  }, [open, node?.id]);

  useEffect(() => {
    if (!open) return;
    void api.agent
      .status()
      .then((status) => setMode(status.mode))
      .catch(() => undefined);
  }, [open]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy, pending]);

  if (!node) return null;

  const scopeAction = (action: AgentAction): AgentAction => {
    if (['generate', 'update_prompt', 'delete_node', 'open_node'].includes(action.type)) {
      const target = action as { node_id?: string };
      if (!target.node_id) return { ...action, node_id: node.id } as AgentAction;
    }
    return action;
  };

  const runActions = async (actions: AgentAction[]) => {
    setPending(null);
    const done: string[] = [];
    for (const action of actions) {
      try {
        await onAction(scopeAction(action));
        done.push(actionLabel(action));
      } catch (err) {
        done.push(`${actionLabel(action)}失败：${(err as Error).message}`);
      }
    }
    setMessages((prev) => [...prev, { role: 'assistant', content: `已执行：${done.join(' · ')}` }]);
  };

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || busy) return;
    const next: AgentMessage[] = [...messages, { role: 'user', content }];
    setMessages(next);
    setInput('');
    setBusy(true);
    setPending(null);
    try {
      const result = await api.agent.chat(projectId, { messages: next, canvas_id: canvasId, node_id: node.id });
      if (result.mode !== mode) setMode(result.mode);
      setMessages((prev) => [...prev, { role: 'assistant', content: result.reply }]);
      if (result.error) setMessages((prev) => [...prev, { role: 'assistant', content: `⚠️ ${result.error}` }]);
      if (result.actions.length) setPending(result.actions.map(scopeAction));
    } catch (err) {
      setMessages((prev) => [...prev, { role: 'assistant', content: `出错了：${(err as Error).message}` }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} width={720} title={`节点助手 · ${node.title ?? '未命名节点'}`} description="只和当前节点对话；执行前会先列出动作清单。">
      <div className="node-agent">
        <div className="node-agent__meta">
          <span className="node-agent__dot" />
          <b>{node.title ?? '未命名节点'}</b>
          <span className="dim">{node.type} · {node.status}{node.versions?.length ? ` · ${node.versions.length} 个版本` : ''}</span>
          <div className="spacer" />
          <span className={classNames('chip', mode === 'llm' ? 'run' : 'idle')}>{mode === 'llm' ? '真实模型' : '本地规则'}</span>
          <button className="btn sm ghost" onClick={onOpenDetails} title="打开模型 / 比例 / 版本等完整设置">
            <Maximize2 size={12} /> 节点详情
          </button>
        </div>

        <div className="node-agent__messages" ref={listRef}>
          {messages.map((message, index) => (
            <div key={index} className={classNames('node-agent__msg', message.role)}>{message.content}</div>
          ))}
          {busy ? (
            <div className="node-agent__msg assistant pending"><Loader2 size={12} className="spin" /> 思考中…</div>
          ) : null}
        </div>

        {pending ? (
          <div className="node-agent__confirm">
            <div className="cv-agent__confirm-head"><ShieldQuestion size={12} /> 执行前确认（{pending.length} 个动作）</div>
            <ul>
              {pending.map((action, index) => (
                <li key={index}><b>{actionLabel(action)}</b>{actionDetail(action) ? <span className="dim"> · {actionDetail(action)}</span> : null}</li>
              ))}
            </ul>
            <div className="row" style={{ gap: 6 }}>
              <button className="btn primary sm" onClick={() => void runActions(pending)}><Check size={12} /> 执行</button>
              <button className="btn sm ghost" onClick={() => { setPending(null); setMessages((prev) => [...prev, { role: 'assistant', content: '已取消这次操作。' }]); }}>取消</button>
            </div>
          </div>
        ) : null}

        <div className="node-agent__quick">
          {NODE_QUICK.map((item) => (
            <button key={item.label} className="chip" disabled={busy || Boolean(pending)} onClick={() => void send(item.text)}>{item.label}</button>
          ))}
        </div>

        <div className="node-agent__input">
          <textarea
            className="textarea"
            rows={2}
            placeholder="和这个节点说：重新生成 / 提示词改成… / 出 3 张 / 删除（回车发送）"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
          />
          <button className="btn primary sm" disabled={busy || !input.trim()} onClick={() => void send(input)}>
            {busy ? <Loader2 size={13} className="spin" /> : <ArrowUp size={13} />} 发送
          </button>
        </div>
      </div>
    </Modal>
  );
}
