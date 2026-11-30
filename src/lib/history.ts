import { useCallback, useRef, useState } from 'react';

export interface HistoryCommand {
  label: string;
  undo: () => Promise<unknown> | unknown;
  redo: () => Promise<unknown> | unknown;
}

/**
 * 轻量撤销栈：命令持有「反向 / 正向」两个动作，页面只负责把一次用户动作包成命令。
 * 服务端不做整库回滚，撤销 = 重放反向命令（创建→删除、编辑→写回旧值、删除→按快照恢复）。
 */
export function useHistory(limit = 50) {
  const undoStack = useRef<HistoryCommand[]>([]);
  const redoStack = useRef<HistoryCommand[]>([]);
  const [, setTick] = useState(0);
  const bump = () => setTick((t) => t + 1);

  const push = useCallback(
    (command: HistoryCommand) => {
      undoStack.current.push(command);
      if (undoStack.current.length > limit) undoStack.current.shift();
      redoStack.current = [];
      bump();
    },
    [limit],
  );

  const undo = useCallback(async (): Promise<string | null> => {
    const command = undoStack.current.pop();
    if (!command) return null;
    try {
      await command.undo();
      redoStack.current.push(command);
      bump();
      return command.label;
    } catch (err) {
      undoStack.current.push(command);
      bump();
      throw err;
    }
  }, []);

  const redo = useCallback(async (): Promise<string | null> => {
    const command = redoStack.current.pop();
    if (!command) return null;
    try {
      await command.redo();
      undoStack.current.push(command);
      bump();
      return command.label;
    } catch (err) {
      redoStack.current.push(command);
      bump();
      throw err;
    }
  }, []);

  const reset = useCallback(() => {
    undoStack.current = [];
    redoStack.current = [];
    bump();
  }, []);

  return {
    push,
    undo,
    redo,
    reset,
    canUndo: undoStack.current.length > 0,
    canRedo: redoStack.current.length > 0,
    undoCount: undoStack.current.length,
    redoCount: redoStack.current.length,
    undoLabel: undoStack.current.at(-1)?.label ?? null,
    redoLabel: redoStack.current.at(-1)?.label ?? null,
  };
}
