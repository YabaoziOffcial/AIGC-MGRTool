import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Bot, Loader2, X } from 'lucide-react';
import type { AgentAction, AgentMessage } from '../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { classNames } from '../../lib/format.ts';

const WELCOME: AgentMessage = {
  role: 'assistant',
  content: [
    '我是画布助手。可以直接指挥我：',
    '· 「生成 3 张三视图：角色正面侧面背面」',
    '· 「加一个提示词节点：霓虹灯下的巷口」',
    '· 「把这些入库」「整理一下画布」',
  ].join('\n'),
};

const QUICK: { label: string; text: string }[] = [
  { label: '整理画布', text: '整理一下画布' },
  { label: '全部入库', text: '把这些入库' },
  { label: '出 3 张', text: '生成 3 张：雨夜天台，红衣女孩，电影感' },
];

function actionLabel(action: AgentAction): string {
  switch (action.type) {
    case 'create_node':
      return `新建${action.node_type === 'text' ? '提示词' : action.node_type === 'video' ? '视频' : '图片'}节点`;
    case 'generate':
      return '排队生成';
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
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    api.agent
      .status()
      .then((status) => {
        if (alive) setMode(status.mode);
      })
      .catch(() => {
        /* 忽略：状态拿不到就按规则模式展示 */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || busy) return;
    const next: AgentMessage[] = [...messages, { role: 'user', content }];
    setMessages(next);
    setInput('');
    setBusy(true);
    try {
      const result = await api.agent.chat(projectId, { messages: next, canvas_id: canvasId });
      if (result.mode !== mode) setMode(result.mode);
      setMessages((prev) => [...prev, { role: 'assistant', content: result.reply }]);
      if (result.error) {
        setMessages((prev) => [...prev, { role: 'assistant', content: `⚠️ ${result.error}` }]);
      }
      if (result.actions.length) {
        const done: string[] = [];
        for (const action of result.actions) {
          try {
            await onAction(action);
            done.push(actionLabel(action));
          } catch (err) {
            done.push(`${actionLabel(action)}失败：${(err as Error).message}`);
          }
        }
        setMessages((prev) => [...prev, { role: 'assistant', content: `已执行：${done.join(' · ')}` }]);
      }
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

      <div className="cv-agent__quick">
        {QUICK.map((item) => (
          <button key={item.label} className="chip" disabled={busy} onClick={() => void send(item.text)}>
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

export { actionLabel };
