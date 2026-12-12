# AGENTS.md — DidaSync

## 0. 适用范围与优先级

- 只约束本仓库的开发与验证。
- 优先级：用户明确指令 > 本文件 > 代码注释 / 其他文档。
- 目标：用**最少探索、最少试错**完成改动。先读本文件，再动代码。

## 1. 项目一句话

- Obsidian ↔ Dida365/TickTick 的任务同步插件（个人 fork，上游 MIT，fork 增量为时间段视图子任务等）。
- 插件 id `didasync`；产物是 esbuild 打包的 `main.js`。

## 2. 构建 / 测试 / 部署

- 构建：`npm run build`（esbuild → `main.js`）；监听：`npm run dev`。
- 测试：`npm test`（跑全部）；单个如 `npm run test:i18n`。测试无框架，直接 tsc/esbuild + node。**无 lint 脚本**。
- 类型基线：`npx tsc --noEmit` 在本仓库**本来就有约 89 条错误**（`tsconfig` 中 `noImplicitAny:false`、`strictNullChecks:false`）。**不要清零**，只要求"不新增"（以实测为准）。
- 本地安装：把 `main.js` / `styles.css` / `manifest.json` 放进插件的安装目录，再在 Obsidian 里 **Reload app without saving**（改 JS/CSS 后都要 reload）。
- 发布：打 tag → `.github/workflows/release.yml` 自动构建并上传 `main.js/manifest.json/styles.css`；版本用 `npm run version`（`version-bump.mjs`）。

## 3. 模块地图（先看这里，别全仓搜）

| 路径 | 职责 |
| --- | --- |
| `src/main.ts` | 入口：onload、命令、视图注册、事件广播、设置装配。**约 3.7K 行，慎改** |
| `src/views/TaskView.ts` | 侧边栏任务视图（列表/时间块/日历）。**约 5.3K 行，核心大文件** |
| `src/views/DidaTimeBlockView.ts` | 时间段视图，**继承 TaskView**（viewMode=timeblock） |
| `src/views/TaskActionMenu.ts` | `- [ ]` 行内菜单（同步到滴答/关联/日期/优先级/重复） |
| `src/modals/*` | 各类弹窗（AddTask、DatePicker、Repeat、**TimelineViewModal**、TaskNoteSync…） |
| `src/sync/*` | 同步引擎：`UnifiedSyncEngine` 编排；`TaskSyncService` 与滴答 API 往返；Conflict/Outbox/Reconciler |
| `src/managers/SyncManager.ts` | 核心同步门面 |
| `src/managers/NativeTaskSyncManager.ts` | markdown `- [ ]` 行 ↔ 滴答（**仅带链接的行**） |
| `src/managers/NoteSyncManager.ts` | 滴答**笔记** ↔ Obsidian 笔记（默认关） |
| `src/managers/TaskNoteSyncManager.ts` | 把任务写进笔记的 didasync 块（**手动/快照**） |
| `src/managers/RepeatTaskManager.ts`、`src/core/RRuleParser.ts` | 重复规则 |
| `src/managers/McpServerManager.ts` | MCP 服务（**桌面专用**） |
| `src/api/DidaApiClient.ts` | Dida/TickTick HTTP API |
| `src/taskLineFormat.ts` | `- [ ]` 行解析/生成（emoji 元数据 + `[🔗Dida](obsidian://…)` 链接） |
| `src/taskTree.ts` `taskIndex.ts` `taskNoteBlock.ts` `taskNoteContext.ts` `taskNotePath.ts` `taskSchedule*.ts` `timeGrid.ts` `calendar*.ts` `completedTaskCache.ts` | 纯函数工具（有单测） |
| `src/i18n.ts` | en + zh 文案字典（**必须成对**） |
| `src/eventOut.ts` | 对外广播的完成/取消事件契约 |
| `src/editor/NativeTaskActionExtension.ts` | 编辑器里 `- [ ]` 行尾的按钮 |
| `src/platform/DesktopOAuthCallbackServer.ts` | 桌面 OAuth 回调服务器 |
| `src/settings/views/*` | 设置页分区 |
| `src/skills/dida-skill-doc.ts`、`skills/dida.md` | MCP 的 skill 文档 |
| `styles.css` | **约 6.5K 行、同一选择器多处重复定义**；新规则**追加到末尾** |

## 4. 已知坑（改前必读，避免试错长尾）

1. **i18n 必须成对**：`messages.en` 与 `messages.zh` 的 key 必须完全一致（`tests/i18n.test.ts` 断言）。只加一种语言必挂测试。
2. **移动端不得急切加载桌面模块**：`http`/`electron` 只能在非移动端**动态 import**（见 `main.ts` 里 `McpServerManager` 的 `await import`）。`tests/mobileCompatibility.test.ts` 会在模拟移动端下断言未加载这些模块。新增桌面功能照此模式。
3. **CSS 重复定义**：同名选择器多条，**最后一条生效**；新样式追加末尾，别改中间。
4. **别碰 token / `data.json`**：插件的 `data.json` 存 OAuth token、`mcpToken`、任务缓存。禁止读取后外泄、提交或打印；示例一律用假值。
5. **四个同步面别搞混**（最易错）：
   - 任务同步：滴答 ↔ `data.json`（`SyncManager` / `sync/*`）
   - 原生任务同步：markdown `- [ ]` 行 ↔ 滴答（`NativeTaskSyncManager`，**仅带 Dida 链接的行**）
   - 笔记同步：滴答笔记 ↔ Obsidian 笔记（`NoteSyncManager`，默认关）
   - 任务写入笔记块：把某范围任务写进 `> [!todo]` didasync 块（`TaskNoteSyncManager`，**手动/快照**）
6. **链接即契约**：`[🔗Dida](obsidian://dida-task?didaId=…)` 是行与滴答任务的绑定键，去链接=断开同步。解析/生成只走 `taskLineFormat.ts`，别自写正则。
7. **别重造抽象**：vault 读写走 Obsidian API；同步走现有 service；不要绕过它们直接改文件或自建 HTTP。
8. **端口/服务**：MCP 绑 `127.0.0.1:${mcpPort||35829}`（桌面专用）；OAuth 回调端口 `serverPort`（默认 `8080`）。不要改默认端口。
9. **对外事件契约**：广播用 `eventOut.ts` 的 `dida-sync:task-completed` / `dida-sync:task-uncompleted`（payload `version: 1`）；下游依赖其结构，改结构视为 breaking，需升 `version`。
10. **日期按时区**：按本地时区（如 `+08:00`）比较"今天"，不要用 UTC 直接判。

## 5. 改完必做验证

- [ ] `npm run build` 通过
- [ ] `npm test` 全绿
- [ ] `npx tsc --noEmit` 错误数 **不大于** 基线（记录改前/改后数字）
- [ ] 改了 JS/CSS：放进安装目录并 Reload 后自测
- [ ] 改了 i18n
- [ ] 改了对外事件或行格式：说明兼容性影响与 `version` 处理

## 6. 提交 / PR 约定

- 提交信息用 `type(scope): summary`（feat/fix/docs/chore…）。
- 未经明确同意，不要 commit / push / 打 tag / 建 Release。
- **PR 规则的适用范围**：以下带【fork 生效】的规则**只在确认本仓库是「原仓库的 fork」时才应用**（即本仓库相对上游积累了大量 diff、需要回收给上游时）。
  - 判定是否 fork：存在上游远程/上游地址，或 `gh repo view <repo>` 显示 `parent`。例：`SavingPot/Obsidian-DidaSync` 的 parent 是 `CYZice/Obsidian-DidaSync`。
  - 若本仓库**本身就是原仓库**（没有上游 parent），则这些规则不适用，按原仓库自身的协作方式处理。
- **【fork 生效】PR 默认发往上游**：用户只说「发起 PR / 提 PR」时，默认对**上游原仓库**开 PR（base = `<upstream>:main`，head = `SavingPot:<你的分支>`）；用来开 PR 的分支要**基于 `upstream/main`**（或只含本次改动），别把 fork 领先上游的历史一并带进 PR。
- **【fork 生效】改动要拆分，不要一股脑塞进一个 PR**：当 fork 相对上游积累了很多改动时，按**主题/依赖**拆成多个独立 PR。
  - 示例：一个 PR 修某个 bug、一个 PR 加文档、一个 PR 优化时间线界面、一个 PR 优化日历界面。
  - 拆分前提是各改动**相互独立**（可单独合并）；相互有依赖的改动才合并进同一个 PR，或在 PR 里注明依赖顺序。
- **【fork 生效】开 PR 前先查重**：先 `gh pr list --repo <upstream> --state all`；
  - 同类改动已有 **open** 的 PR：在其分支追加提交、或等它合并，**不要**再开新的；
  - 已 **merged/closed** 的：确认本次确实是新的增量（改动/问题不同）再发，否则不要重发。
- 只有在**本 fork 内部**协作（分支 → `SavingPot:main`）时才把 PR 开在自己仓库；这与「默认上游」不同，需用户明确要求。

## 7. AI 如何自主维护本文件

- **何时更新**：新增/移动模块 → 补 §3；发现可复现的坑 → 补 §4；构建/测试/端口/契约变化 → 改 §1/§2/§4；用户纠正过你的假设 → 补 §4。
- **怎么写**：**先验证再写**（跑过命令或看过代码路径），不猜测；一条一义、可执行；写清"症状 → 正确做法"，不写泛泛道理。
- **边界**：只增改**有证据**的条目；不整篇重写；改动小而聚焦；不确定就**问用户**，不编造。
- **纪律**：保持精简（本文件是省 token 用的，不是百科）；合并/删除重复或过时条目；每次更新在"变更记录"追加一行。
