# Rust 复写可行性分析（DSH `0.3.0-rc.5`）

日期：2026-12-25。结论针对当前 `dsh-todo-progress` 插件：宿主端 Cordis 插件 + 浏览器端 React slot 覆盖，核心逻辑是校验、5% 吸附/展示和会话投影。

## 结论先行

**当前功能不建议用 Rust 全量复写。** 这个插件的复杂度不在计算，而在 DSH 的插件生命周期、JSON Schema 子集限制、React 界面渲染和热更新；这些都必须留在 JavaScript/TypeScript 一侧。当前约 22 KB 纯 JS，Rust 重写带来的性能收益几乎为零，却会引入 WASM/原生二进制打包、跨平台分发、构建审批和调试成本。

**如果后续迭代出现计算密集模块，推荐“JS 外壳 + Rust/WASM 核心”的渐进路线**，而不是替换整个插件。Rust 可作为纯函数或重计算库，经 WebAssembly 供宿主/浏览器共用；只有需要文件、SQLite、长驻服务等能力时，再考虑宿主端 napi-rs 原生扩展或可选 sidecar。

## 各层技术约束

| 层 | 当前实现 | DSH 契约 | Rust 能否直接替换 |
| --- | --- | --- | --- |
| 插件清单/bundle 注入 | `package.json` + `cordis.patch.yml` | DSH plugin bundle，最终由 Node ESM 加载 | 否，至少保留 manifest 与 JS 入口 |
| 宿主端插件 | `index.js`：Cordis `apply(ctx)`，注册投影、监听 agent 生命周期、注册工具 | DSH 运行在 Node 进程内；插件是 ESM 模块，依赖 Cordis 服务 | 否，但可调用 WASM 或 napi-rs addon |
| 工具参数/输出 schema | `parameters` / `output.schema` JSON Schema 对象 | 仅支持 `type/oneOf/properties/required/additionalProperties/items/enum/const + annotations`；`minimum/maximum/multipleOf` 会使注册抛错并回退到内置 `todo_write` | 需由 JS 构造并裁剪 schema，Rust 不能直接注册 |
| 浏览器 UI | `client.js`：`window.__ModuleLoader__.load`，注入 React，覆盖 `conversation.input.dock` | 需要浏览器可加载的客户端 bundle，并匹配 DSH 的 slot 协议 | 否；Rust→WASM 可复用逻辑，UI 仍需 React/JS |
| 热重载/生命周期 | `plugin_manager.set_plugin(enabled:true)`、`ctx.effect`、`agent/created|disposed` | 热重载期间可能短暂发生工具名冲突；需能释放资源、重试挂载 | Rust 模块本身不管生命周期，由 JS 包一层 |

## 路线对比

### A. Rust → WebAssembly（wasm-bindgen / wasm-pack）— 推荐用于纯核心

- **做法**：新建 `core/` Rust crate，暴露纯函数如 `validate_todos`、`normalize_progress`、将来的 `estimate_progress` 或 `parse_transcript`；`wasm-bindgen` 生成 JS glue；宿主端与浏览器端共用同一份算法。
- **优点**：无平台特定二进制（浏览器/Node 同一产物）；不执行安装脚本也能通过 Git 安装；内存安全，适合解析不可信文本。
- **限制**：DSH 客户端加载器不是普通打包器，`.wasm` 资源和初始化时机需要先做 PoC；CSP/`file://` 路径在桌面壳里可能限制 `fetch`/`instantiateStreaming`，可考虑内联 base64 或 rollup/wasm 插件；工具 schema 仍必须由 JS 生成。WASM 体积（最小几十 KB）对比当前纯 JS 的校验/取整并不划算。
- **适合**：未来需要分析模型输出流、长会话日志、模糊估计完成度、批量规则计算等模块。

### B. Rust → napi-rs 原生扩展（`.node`）— 只适合宿主端重计算

- **做法**：Rust 编译为 N-API addon，宿主 `index.js` 动态 `import`；浏览器继续用 JS/单独 WASM。
- **优点**：可调用完整 Rust 生态、原生线程、SQLite、文件/网络；性能上限最高。
- **限制**：需为 Windows/macOS/Linux × x64/arm64 提供预编译包，或让用户本机装 Rust 并运行构建脚本（DSH 安装会要求显式确认 build scripts，普通用户门槛高）；Electron/Node ABI、代码签名、杀软误报、崩溃影响宿主进程都要处理；浏览器端不能使用。
- **判断**：除非插件新增本地索引/分析服务且被 profiling 证明是瓶颈，否则不建议。

### C. Rust sidecar / 本地服务 — 重能力时再考虑

- **做法**：Rust 独立可执行文件或常驻进程，经 stdio/JSON-RPC/本地 HTTP 与宿主插件通信。
- **优点**：语言边界清晰，崩溃隔离，可复用独立工具；方便做长耗时索引或本地数据服务。
- **限制**：仍需按平台分发二进制，处理启动、超时、崩溃重启、端口/权限/升级、撤销与孤儿进程；只服务宿主端，UI 仍要 JS。对当前“校验一个 0–100 的数并画条”明显过重。

### D. 全量 Rust（含 UI）— 不可行/不推荐

DSH 目前不提供 Rust 原生插件 ABI，也不支持用 Yew/Leptos/Dioxus 直接替换 React slot 组件。强行全量 Rust 仍要保留 JS/TS 壳层和 React 渲染层，最终变成“Rust 核心 + JS 胶水”，失去全量重写的意义。当前收益预估为负。

## 当前代码逐项判断

| 逻辑 | 代码量级 | Rust 化价值 | 说明 |
| --- | --- | --- | --- |
| 5% 校验/取整 | 数行 | 极低 | 纳秒级纯运算；JS 已由 schema enum + 运行时双重校验 |
| `todosProgress` 投影 | 约 20 行 | 低 | 依赖 session 事件与 Cordis，不能搬走 |
| 工具注册/覆盖内置工具 | 核心复杂度所在 | 无 | 必须 JS；还涉及热重载重试 |
| React 任务面板/进度条/折叠 | 约 300 行 | 无 | 必须客户端 JS/React |
| 从模型轨迹自动估进度（未来） | 可能重 | 中-高 | Rust/WASM 的合理切入点，但先应做 JS 原型和指标测量 |
| 历史记录/统计/本地持久化（未来） | 中 | 中 | 若数据量大再选 WASM+IndexedDB 或宿主 napi/sidecar |

## 如果要走 Rust 混合路线：建议阶段

1. **冻结行为契约**：把 `test/host.test.mjs`、`test/client.test.mjs` 作为双实现一致性基线（任何进度只能为 0–100 且是 5 的倍数、已完成恒为 100、旧值就近吸附、schema 只能含 DSH 支持的关键字）。
2. **抽 Rust 纯核心 crate**：只做不依赖 I/O 的算法，使用 `serde` 数据模型；先写 Rust 单测，再编译成 `wasm32-unknown-unknown`。
3. **WASM PoC**：先在 Node 宿主端接线，验证 DSH 桌面/浏览器能否加载；将 WASM 产物随仓库提交，不给安装流程增加 Rust 构建步骤。保留纯 JS 回退实现。
4. **延后原生能力**：只有出现必须访问本机资源或重计算的功能，才增加 napi-rs；用可选依赖 + 预编译多平台二进制 + 加载失败回退，不让插件主流程依赖原生模块。
5. **性能门槛**：用真实长会话测量 JS 基线；只有当处理耗时显著（例如 >50 ms/次或在 UI 帧预算内掉帧）才把该模块下沉 Rust，否则继续 TypeScript/JavaScript。

## 主要风险

- **Schema 兼容**：Rust `schemars` 等生成的 schema 默认可能带 `minimum/maximum/multipleOf`，DSH 会拒绝注册。必须做 schema 适配或改用手写枚举。
- **双实现漂移**：宿主、浏览器、Rust 三处规则要由契约测试约束；显示值必须始终是 5 的倍数。
- **热重载与资源回收**：WASM 实例和 worker 由 JS 持有；插件重载时需清理，避免重复监听或旧实例泄漏。
- **安装体验**：原生 `.node` / sidecar 会破坏“纯 JS 包、免构建、Git 安装”的低摩擦优势。
- **问题本质**：当前真正的痛点是模型是否及时更新进度、UI 文档与模型是否会持续调用 `todo_write`，不是运行速度；Rust 解决不了这些语义问题。

## 推荐决策

- **当前阶段**：继续维护 JS 实现；Rust 复写综合可行性评为**低（全量）/ 中（WASM 核心）**，全量重写投入产出比不成立。
- **触发条件**：出现“自动估算进度/分析大轨迹/本地索引”等重模块并且 JS 实测成为瓶颈时，再按“Rust 纯核心 → WASM → 可选 napi”的顺序演进。
