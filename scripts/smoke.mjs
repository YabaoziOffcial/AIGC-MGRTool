/**
 * 只读冒烟测试：确认服务、数据与静态资源都正常。
 * 用法：npm run smoke [API_BASE]
 */
const base = process.argv[2] || process.env.API_BASE || 'http://127.0.0.1:4317';

function fail(message) {
  console.error(`\n  ✗ ${message}\n`);
  process.exit(1);
}

async function json(path) {
  const res = await fetch(`${base}${path}`);
  if (!res.ok) fail(`${path} → HTTP ${res.status}`);
  return res.json();
}

try {
  const health = await json('/api/health');
  console.log(`  ✓ 服务在线：${health.app} v${health.version}，项目 ${health.projects} 个`);

  const boot = await json('/api/bootstrap');
  if (!boot.app?.version) fail('bootstrap 缺少 app 信息');
  console.log(`  ✓ 启动数据：${boot.projects.length} 个项目 / ${boot.models.length} 个模型 / ${boot.styles.length} 个画风`);

  if (!boot.projects.length) {
    console.log('  ! 没有项目，跳过数据检查');
  } else {
    for (const summary of boot.projects) {
      const chapters = await json(`/api/projects/${summary.id}/chapters`);
      const canvases = await json(`/api/projects/${summary.id}/canvases`);
      const assets = await json(`/api/projects/${summary.id}/assets`);
      console.log(`  ✓ 「${summary.name}」：${chapters.length} 集 / ${summary.stats.shot_count} 分镜 / ${assets.length} 资产 / ${canvases.length} 画布`);
      if (chapters.length) {
        const shots = await json(`/api/chapters/${chapters[0].id}/shots`);
        const firstVersion = shots.flatMap((s) => s.versions)[0];
        console.log(`  ✓ 第 ${chapters[0].no} 集：${shots.length} 条分镜${firstVersion ? '，首个版本文件可访问' : ''}`);
        if (firstVersion?.poster_path) {
          const res = await fetch(`${base}/files/${summary.id}/${firstVersion.poster_path.split('/').map(encodeURIComponent).join('/')}`);
          if (!res.ok) fail(`分镜产物无法访问：HTTP ${res.status}`);
          console.log(`  ✓ 静态文件：${res.headers.get('content-type')} ${res.headers.get('content-length')} bytes`);
        }
      }
      if (canvases.length) {
        const graph = await json(`/api/canvases/${canvases[0].id}`);
        console.log(`  ✓ 画布「${graph.canvas.name}」：${graph.nodes.length} 节点 / ${graph.edges.length} 连线`);
      }
    }
  }

  const tasks = await json('/api/tasks?limit=5');
  console.log(`  ✓ 任务表可查：最近 ${tasks.length} 条`);
  console.log('\n  冒烟通过 ✅\n');
} catch (err) {
  fail(err.message);
}
