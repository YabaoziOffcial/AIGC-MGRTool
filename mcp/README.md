# AIGC管理工具 MCP（Agent 控制接口）

`mcp/server.mjs` 是一个零依赖的 **MCP stdio 服务**，把 AIGC管理工具的本地 REST API 包装成 Agent 可调用的工具。它不直接碰数据库，所有操作都通过本机 `http://127.0.0.1:4317` 完成，因此和 UI 看到的数据完全一致。

## 启动顺序

1. 先启动 AIGC管理工具（便携版双击「启动AIGC管理工具.bat」，或开发模式 `npm run dev`）。
2. 在 MCP 客户端里配置下面的命令；客户端会拉起 `mcp/server.mjs`。

服务端进程会常驻，等待 MCP 客户端通过 stdin 发送 JSON-RPC。

## 配置

### 通用 MCP JSON（Claude Desktop / 其它支持 mcpServers 的客户端）

```json
{
  "mcpServers": {
    "aigc-mgr-tool": {
      "command": "node",
      "args": ["C:\\\\path\\\\to\\\\AIGC-MGRTool\\\\mcp\\\\server.mjs"],
      "env": {
        "AIGC_BASE_URL": "http://127.0.0.1:4317",
        "AIGC_PROJECT_ID": "prj_xxxxxxxx"
      }
    }
  }
}
```

便携版没有安装 Node 时，把 `command` 指向解压目录里的 `node.exe`：

```json
{
  "mcpServers": {
    "aigc-mgr-tool": {
      "command": "C:\\\\aigc-mgr-tool\\\\node.exe",
      "args": ["C:\\\\aigc-mgr-tool\\\\mcp\\\\server.mjs"],
      "env": { "AIGC_BASE_URL": "http://127.0.0.1:4317" }
    }
  }
}
```

### Codex / TOML 风格

```toml
[mcp_servers.aigc-mgr-tool]
command = "node"
args = ["C:/path/to/AIGC-MGRTool/mcp/server.mjs"]
env = { AIGC_BASE_URL = "http://127.0.0.1:4317", AIGC_PROJECT_ID = "prj_xxxxxxxx" }
```

`AIGC_PROJECT_ID` 可省略；省略时默认取第一个项目，也可以用工具的 `project_id` 参数显式指定。

## 工具列表

| 工具 | 作用 |
|---|---|
| `list_projects` | 列出本地项目 |
| `list_characters` / `create_character` | 角色列表 / 新建角色 |
| `set_character_reference` | 把某张图设为角色标准参考（定妆照） |
| `list_voices` / `create_voice` / `bind_character_voice` | TTS 音色资产：列表 / 新建 / 绑定角色 |
| `list_assets` / `upload_asset` | 资产列表 / 导入本地文件 |
| `generate_asset` | **生成定妆照 / 三视图 / 表情 / 场景 / 道具**，可绑定角色并使用标准参考图 |
| `list_chapters` / `list_shots` | 剧集 / 分镜列表（带图片、视频 URL） |
| `create_shot` / `update_shot` | 新建 / 修改分镜提示词、台词、时长 |
| `generate_shot_image` | **分镜先出图**（静帧） |
| `generate_shot_video` | 生成视频，可传 `first_frame_version_id` 做**图生视频** |
| `get_task` | 查询 / 等待任务 |
| `export_project` | 导出交付包（mp4 / HTML / CSV / SRT / zip） |

`generate_asset`、`generate_shot_image`、`generate_shot_video` 默认 `wait: true`，会轮询任务直到完成或失败；完成后返回资产/分镜的 **URL**，多模态 Agent 可用 `include_images: true` 直接拿到图片内容。

## 示例对话

> “在 AIGC 管理工具里找到林见夏这个角色，给她生成 2 张定妆照，保持角色一致，生成完后把图片给我看。”

Agent 会调用：
1. `list_characters` 找 `character_id` 与 `canonical_asset_id`
2. `generate_asset { category: "character", role: "look", character_id, use_reference: true, count: 2, include_images: true }`
3. 返回资产 URL / 图片内容

> “把第 2 集第 3 条分镜先生成静帧，我确认后再用它生成 4 秒视频。”

1. `list_shots { chapter_id }` 拿 `shot_id`
2. `generate_shot_image { shot_id, wait: true }` → 返回 `selected_version.id`
3. `generate_shot_video { shot_id, first_frame_version_id: <上一步 id>, duration_sec: 4 }`

## 注意

- MCP 服务只监听 stdio，不额外开端口；安全边界等同本机 AIGC管理工具（仅 127.0.0.1、无鉴权）。不要把它暴露到公网。
- 生成任务仍受任务队列并发、模型配置与额度限制；未配置真实模型时会用演示引擎生成占位素材并明确标注。
- 参考图一致性依赖所选模型/工作流支持图片输入：ComfyUI 工作流里需要 `LoadImage` + `{{reference_image}}`（或 `{{first_frame}}`）占位符；云端通道走图生图/参考图请求。
