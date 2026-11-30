import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ui] 页面渲染失败', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="page">
          <div className="error-block" style={{ marginTop: 60 }}>
            <div className="row" style={{ gap: 8, marginBottom: 8 }}>
              <AlertTriangle size={16} />
              <b>这个页面渲染时出错了</b>
            </div>
            <div className="mono" style={{ opacity: 0.7, marginBottom: 12 }}>{this.state.error.message}</div>
            <button className="btn sm ghost" onClick={() => this.setState({ error: null })}>
              <RotateCcw size={13} /> 重试渲染
            </button>
            <button className="btn sm ghost" style={{ marginLeft: 8 }} onClick={() => (window.location.hash = '#/')}>
              返回工作台
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
