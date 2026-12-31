# dsh-todo-progress

给 DeepSeek Harness（DSH）会话任务清单加上**逐任务进度条与百分数**，进度以 **5%** 为步进，并自动提醒模型更新进度、在任务真正结束时收尾，避免旧任务一直停在“进行中”。

![逐任务进度效果](preview.png)

本仓库是面向 DSH `0.4.0-rc.2` 的本地实现发布版（不是 `Oak-liuhj/dsh-todo-progress` 上游仓库的代码镜像）。预览图来自真实会话任务面板。

## 安装

已验证环境：DSH Desktop `0.4.0-rc.2`，Windows；`package.json` 通过 `engines.dsh: "^0.4.0-rc.2"` 声明兼容范围。

### 通过 DSH 插件管理安装

在 DSH 里让 agent 调用 `plugin_manager`：

```json
{
  "action": "install_bundle",
  "target": "github:Jchase0126/dsh-todo-progress"
}
```

安装后确认 `dsh-todo-progress` 已启用；若界面还没出现进度条，刷新 DSH 页面或重开窗口。首次加载需要从 GitHub 拉取依赖，网络不通时可先克隆到本地，再用绝对路径作为 `target` 安装。

### 克隆源码与本地开发

```bash
git clone https://github.com/Jchase0126/dsh-todo-progress.git
cd dsh-todo-progress
npm test
```

当前用户的 DSH Desktop profile 通过 `plugin_manager.install_bundle` 的本地绝对路径安装，profile 的 `node_modules/dsh-todo-progress` 链接到本地仓库目录。这种方式便于本地修改后立即重载验证；从 GitHub 安装时则是 profile 下的独立安装副本，不直接跟随本地源码目录。

- 做实验时：改本地仓库并跑 `npm test`；若要让本地 DSH 立即加载改动，可先用 `remove_bundle` 移除 GitHub 版，再用本地仓库的绝对路径 `install_bundle`，或对已链接的本地 bundle 重新调用 `set_plugin(enabled: true)` 触发重载。
- 发布新版本时：提交并推送到 `main`，在 DSH 中通过 `plugin_manager` 重新安装该 bundle（必要时先 `remove_bundle`），然后 `set_plugin(enabled: true)` 或刷新页面。已在运行的 profile 仍使用安装时的快照，不会自动跟踪 GitHub 新提交。

## DSH 0.4 兼容性

- 宿主端使用 `Session.readEvents()` 异步读取已提交的会话历史；读取期间到达的实时 `session/event` 会先缓冲，快照到达后按序合并。旧会话自愈仍在会话载入后异步完成。
- 投影状态改由 `sessionProjections.register()` 返回的句柄（`handle.stateOf(session)`）读取，不再调用 0.4 已弃用的同步 `snapshotEvents()` / `ownEvents()` 或服务级 `stateOf()`。
- 界面端仍注册在 `conversation.input.dock` 的 `todo` 槽位（`priority: -1` 覆盖内置任务面板）；该槽位与工具 `tools/post-execute`、`agent/turn-stopping` 等钩子在 0.4.0-rc.2 中继续可用。
- 兼容范围以 `package.json` 的 `engines.dsh` 为准；本版验证于 `0.4.0-rc.2`，不承诺更早的 DSH 版本。

## 工作方式

- **宿主端 `index.js`**：注册 `todosProgress` 会话投影，并为每个活跃 agent 注册一个同名 `todo_write` 工具覆盖内置实现。
- **每个任务**必须包含 `content`、`status`（`pending` / `in_progress` / `completed`）和 `progress`（`0, 5, 10, ..., 100` 的整数）。
- 非 5 的倍数会被拒绝，例如：

  ```text
  Error: invalid arguments: todos[0].progress must be a multiple of 5 from 0 to 100
  ```

- 已完成任务固定为 `100%`；进行中任务可报告 `45%`、`65%` 等部分进度；待办为 `0%`。
- 旧任务记录中的非整五进度在加载时吸附到最近的 5 的倍数，浏览器也按相同规则显示。
- **界面端 `client.js`**：`todo` 槽位以 `priority: -1` 覆盖内置任务面板，在每个任务下渲染进度条、5% 刻度和无障碍 `progressbar`。
- 进度条默认展开；点标题栏可折叠/展开。

### 防“假进行中”兜底

进度仍由模型通过 `todo_write` 主动上报；插件负责校验、归一化、展示和以下两道兜底：

1. **运行中提醒**：任务列表里还有未完成项时，若自上次 `todo_write` 后已过 2 个模型步骤或累计 5 次其他工具调用，插件通过 `tools/post-execute` 注入一次进度提醒，要求模型用 5% 步进更新清单。工具批次会等完成后再注入，下一步重置计数。
2. **结束时自动收尾**：在正常结束一轮回复（`agent/turn-stopping`）时，如果本轮确实执行过工作工具，且清单仍有未完成项，插件追加一条 `todo/write`，把剩余项全部标为 `completed` / `100%`。主动中断、有新的排队消息、助手消息被中断、本轮使用过 `ask_user_question` / `exit_plan_mode`，或只有计划但没做实际工作的情况不会自动收尾。
3. **旧会话自愈**：插件加载、热重载或会话载入时，如果发现某个空闲会话已经正常结束且做过实际工作，但清单仍停在未完成状态，会补写一条全部 `completed` / `100%` 的快照，因此已经卡住的旧面板也会恢复；仍在运行或非正常结束的会话不会被改动。

可选配置（在插件条目下通过 `config` 覆盖）：`stepThreshold`（默认 `2`）、`callThreshold`（默认 `5`）、`autoCompleteOnTurnEnd`（默认 `true`）。

## 本地开发

```bash
npm run check
npm test          # HOST_OK / CLIENT_OK
```

- `test/host.test.mjs`：校验工具 schema（21 个 5% 步值枚举）、拒绝非法进度、旧值吸附、投影句柄、异步历史读取与载入自愈、热重载冲突重试，以及进度提醒、正常结束自动收尾、中止/交互/无工作跳过。
- `test/client.test.mjs`：用最小 React mock 渲染面板，校验 5% 步进、每任务进度条、折叠切换和空列表隐藏。

安装为本地源码路径时，改完代码后让 DSH 插件管理器对 `include:todo-progress` 执行 `set_plugin(enabled: true)` 热重载即可；安装自 GitHub 时需先重新安装新快照。修改宿主端时需确认自定义 `todo_write` 仍成功挂载（内置回退实现不认识 `progress` 字段）。

Rust 复写/混合实现的可行性见 [docs/rust-feasibility.md](docs/rust-feasibility.md)。

## 目录结构

```text
.               插件源码与 manifest
locale/         文案
test/           Node 离线测试（不依赖 DSH 安装）
docs/           设计与可行性分析
index.js        宿主端 Cordis 插件
client.js       浏览器端 UI 插件
cordis.patch.yml  向 DSH profile 注入 bundle 的补丁
```

## License

MIT © 2026 Jchase0126
