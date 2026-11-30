import { useEffect } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { AppShell } from './components/AppShell.tsx';
import { HomePage } from './features/home/HomePage.tsx';
import { ProjectPage } from './features/project/ProjectPage.tsx';
import { SettingsPage } from './features/settings/SettingsPage.tsx';
import { useRoute } from './lib/router.ts';
import { useApp } from './lib/store.ts';

export function App() {
  const route = useRoute();
  const booted = useApp((s) => s.booted);
  const bootError = useApp((s) => s.bootError);
  const init = useApp((s) => s.init);

  useEffect(() => {
    void init();
  }, [init]);

  if (bootError) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <div className="boot-error-icon">
            <AlertTriangle size={20} />
          </div>
          <h1>连不上本地服务</h1>
          <p>{bootError}</p>
          <p className="dim">请确认终端里 <code className="mono">npm run dev</code> 或 <code className="mono">npm start</code> 正在运行。</p>
          <button className="btn primary" onClick={() => window.location.reload()}>
            <RefreshCw size={14} /> 重新加载
          </button>
        </div>
      </div>
    );
  }

  if (!booted) {
    return (
      <div className="boot-screen">
        <div className="boot-logo">叙</div>
        <div className="boot-text">
          <Loader2 size={15} style={{ animation: 'spin .9s linear infinite' }} /> 正在启动本地制片台…
        </div>
      </div>
    );
  }

  return (
    <AppShell>
      {route.name === 'home' ? <HomePage /> : route.name === 'settings' ? <SettingsPage /> : <ProjectPage projectId={route.projectId} view={route.view} query={route.query} />}
    </AppShell>
  );
}
