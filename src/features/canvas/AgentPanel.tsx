import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Bot, Check, Loader2, ShieldQuestion, X } from 'lucide-react';
import type { AgentAction, AgentMessage } from '../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { classNames } from '../../lib/format.ts';

const WELCOME: AgentMessage = {
  role: 'assistant',
  content: [
    '我是画布助手。可以直接指挥我：',
    '· 「生成 3 张三视图：角色正面侧面背面」',
    '· 「把「提示词」的提示词改成 雨夜天台」',
    '· 「把「提示词」连到「图片 01」」',
    '· 「删除「备注」」「把这些入库」「整理画布」',
    '动作执行前会先问你一次。',
  ].join('\n'),
};

const QUICK: { label: string; text: string }[] = [
  { label: '整理画布', text: '整理一下画布' },
  { label: '全部入库', text: '把这些入库' },
  { label: '出 3 张', text: '生成 3 张：雨夜天台，红衣女孩，电影感' },
];

export function actionLabel(action: AgentAction): string {
  switch (action.type) {
    case 'create_node':
      return `新建${action.node_type === 'text' ? '提示词' : action.node_type === 'video' ? '视频' : '图片'}节点`;
    case 'generate':
      return '排队生成';
    case 'update_prompt':
      return '改提示词';
    case 'connect':
      return '连线';
    case 'delete_node':
      return '删除节点';
    case 'sync_assets':
      return '同步资产';
    case 'auto_layout':
      return '自动排版';
    case 'open_node':
      return '打开节点';
    default:
      return String((action as { type?: string }).type ?? '动作');
  }
}

export function actionDetail(action: AgentAction): string {
  if (action.type === 'create_node') return action.prompt ? action.prompt.slice(0, 40) : '空节点';
  if (action.type === 'update_prompt') return action.prompt.slice(0, 40);
  if (action.type === 'connect') return `${action.from_title ?? '?'} → ${action.to_title ?? '?'}`;
  if (action.type === 'delete_node' || action.type === 'open_node') return action.node_title ?? '';
  return '';
}

export function AgentPanel({
  projectId,
  canvasId,
  onAction,
  onClose,
}: {
  projectId: string;
  canvasId: string | null;
  onAction: (action: AgentAction) => Promise<unknown>;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<AgentMessage[]>([WELCOME]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'llm' | 'rule'>('rule');
  const [pending, setPending] = useState<AgentAction[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    api.agent
      .status()
      .then((status) => {
        if (alive) setMode(status.mode);
      })
      .catch(() => {
        /* 状态拿不到就按规则模式展示 */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy, pending]);

  const runActions = async (actions: AgentAction[]) => {
    setPending(null);
    const done: string[] = [];
    for (const action of actions) {
      try {
        await onAction(action);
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
      const result = await api.agent.chat(projectId, { messages: next, canvas_id: canvasId });
      if (result.mode !== mode) setMode(result.mode);
      setMessages((prev) => [...prev, { role: 'assistant', content: result.reply }]);
      if (result.error) {
        setMessages((prev) => [...prev, { role: 'assistant', content: `⚠️ ${result.error}` }]);
      }
      if (result.actions.length) setPending(result.actions);
    } catch (err) {
      setMessages((prev) => [...prev, { role: 'assistant', content: `出错了：${(err as Error).message}` }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="cv-agent">
      <div className="cv-panel-head">
        <span className="cv-agent__title">
          <Bot size={13} /> 画布助手
        </span>
        <span className={classNames('chip', mode === 'llm' ? 'run' : 'idle')} title={mode === 'llm' ? '已接云端对话模型' : '未配 API Key，走本地规则'}>
          {mode === 'llm' ? '真实模型' : '本地规则'}
        </span>
        <button className="icon-btn" onClick={onClose} title="收起助手">
          <X size={14} />
        </button>
      </div>

      <div className="cv-agent__messages" ref={listRef}>
        {messages.map((message, index) => (
          <div key={index} className={classNames('cv-agent__msg', message.role)}>
            {message.content}
          </div>
        ))}
        {busy ? (
          <div className="cv-agent__msg assistant pending">
            <Loader2 size={12} className="spin" /> 思考中…
          </div>
        ) : null}
      </div>

      {pending ? (
        <div className="cv-agent__confirm">
          <div className="cv-agent__confirm-head">
            <ShieldQuestion size={12} /> 执行前确认（{pending.length} 个动作）
          </div>
          <ul className="cv-agent__confirm-list">
            {pending.map((action, index) => (
              <li key={index}>
                <b>{actionLabel(action)}</b>
                {actionDetail(action) ? <span className="dim"> · {actionDetail(action)}</span> : null}
              </li>
            ))}
          </ul>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn primary sm" onClick={() => void runActions(pending)}>
              <Check size={12} /> 执行
            </button>
            <button
              className="btn sm ghost"
              onClick={() => {
                setPending(null);
                setMessages((prev) => [...prev, { role: 'assistant', content: '已取消这次操作。' }]);
              }}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      <div className="cv-agent__quick">
        {QUICK.map((item) => (
          <button key={item.label} className="chip" disabled={busy || Boolean(pending)} onClick={() => void send(item.text)}>
            {item.label}
          </button>
        ))}
      </div>

      <div className="cv-agent__input">
        <textarea
          className="textarea"
          rows={2}
          placeholder="描述你要的节点或操作，回车发送（Shift+回车换行）"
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
    </aside>
  );
}
