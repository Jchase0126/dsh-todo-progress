# dsh-todo-progress

给 DeepSeek Harness（DSH）会话任务清单加上**逐任务进度条与百分数**，进度以 **5%** 为步进。

![逐任务进度效果](preview.png)

本仓库是面向 DSH `0.3.0-rc.5` 的本地实现发布版（不是 `Oak-liuhj/dsh-todo-progress` 上游仓库的代码镜像）。首页的 45% 截图来自真实会话任务面板。

## 安装

已验证环境：DSH Desktop `0.3.0-rc.5`，Windows。

### 通过 DSH 插件管理安装

在 DSH 里让 agent 调用 `plugin_manager`：

```json
{
  "action": "install_bundle",
  "target": "github:Jchase0126/dsh-todo-progress"
}
```

安装后确认 `dsh-todo-progress` 已启用；若界面还没出现进度条，刷新 DSH 页面或重开窗口。首次加载需要从 GitHub 拉取依赖，网络不通时可先克隆到本地，再用绝对路径作为 `target` 安装。

### 从源码安装到当前用户 profile

```bash
git clone https://github.com/Jchase0126/dsh-todo-progress.git
cd dsh-todo-progress
npm test
```

然后在 DSH 中用本地目录路径安装（或写入 profile 的 `dependencies`，再让插件管理器加载）。升级时先拉取新提交，再 `set_plugin` 启用该插件；若客户端 bundle 没热更新，刷新页面。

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

> 进度由模型通过 `todo_write` 主动上报，插件负责校验、归一化和展示。若模型不主动更新，插件不能从输出流准确推断实际完成度。

## 本地开发

```bash
npm run check
npm test          # HOST_OK / CLIENT_OK
```

- `test/host.test.mjs`：校验工具 schema（21 个 5% 步值枚举）、拒绝非法进度、旧值吸附、投影、热重载冲突重试。
- `test/client.test.mjs`：用最小 React mock 渲染面板，校验 5% 步进、每任务进度条、折叠切换和空列表隐藏。

改完代码后，让 DSH 插件管理器对 `include:todo-progress` 执行 `set_plugin(enabled: true)` 热重载。修改宿主端时需确认自定义 `todo_write` 仍成功挂载（内置回退实现不认识 `progress` 字段）。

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
