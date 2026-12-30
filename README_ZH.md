<h1 align="center">DidaSync</h1>

<p align="center"><b>让滴答清单 / TickTick 的任务，自然进入 Obsidian。</b></p>

<p align="center">
在手机上快速记录，在 Obsidian 中安排、书写和回顾。DidaSync 将行动系统与笔记系统连接为一个连续的工作流。
</p>

<p align="center">
<a href="https://github.com/CYZice/Obsidian-DidaSync/stargazers"><img src="https://img.shields.io/github/stars/CYZice/Obsidian-DidaSync?style=flat-square&color=6c5ce7" alt="GitHub Stars"></a>
<a href="https://github.com/CYZice/Obsidian-DidaSync/releases/latest"><img src="https://img.shields.io/github/v/release/CYZice/Obsidian-DidaSync?style=flat-square&color=00b894" alt="Latest Release"></a>
<a href="https://github.com/CYZice/Obsidian-DidaSync/blob/main/LICENSE"><img src="https://img.shields.io/github/license/CYZice/Obsidian-DidaSync?style=flat-square&color=636e72" alt="License"></a>
</p>

<p align="center"><a href="./README.md">English</a> | <b>简体中文</b></p>

## 从收集，到完成，再到回顾

| 记录行动 | 安排执行 | 沉淀回顾 |
| :-- | :-- | :-- |
| 在滴答清单 / TickTick 中快速记录任务和笔记。 | 在 Obsidian 侧边栏、时间块和日历中组织任务。 | 将任务写入日记、周记或复盘笔记。 |

| 任务侧边栏 | 时间块视图 |
| :--: | :--: |
| ![任务侧边栏中的项目和展开的子任务](./assets/readme/zh/task-sidebar.png) | ![同一组任务在当天的时间块](./assets/readme/zh/time-block.png) |
| 按项目整理任务和子任务。 | 把任务安排到当天的时间轴上。 |

## 选择你的工作方式

### 同步任务

在 Obsidian 中查看、创建、完成和整理滴答任务。支持项目、子任务、拖拽、日期、提醒与重复规则的双向同步。想在大屏上安排日程，可运行 **DidaSync: 在主工作区打开任务视图**。

### 在笔记里行动

把 Markdown 的 `- [ ]` 关联到滴答任务；或按日、周、月、年把任务写进你的笔记模板。

要创建子任务，请先在“同步”设置中开启“根据缩进创建子任务”，再同步或关联父任务，缩进其下方的 checkbox 并执行创建滴答任务。

![任务写入笔记的设置](./assets/readme/zh/note-settings.png)

### 按月安排，按年回顾

周历、月历和年历都只显示或统计顶层任务。在周历或月历点开父任务，再点子任务计数即可展开。月历日期格放不下当天所有顶层任务时，点击「+N」查看完整列表。在年历勾选「显示已完成」，将鼠标悬停在高亮日期上，即可查看当天的待办和完成数量。

![十二月的待办和已完成任务](./assets/readme/zh/month.png)

![标出有任务日期的年历](./assets/readme/zh/year.png)

### 把闪念带回 Vault

将滴答 NOTE 一条一文件同步为 Markdown，继续在 Obsidian 中扩写、整理和回顾。

## 功能一览

| 功能 | 何时使用 | 入口 |
| --- | --- | --- |
| 双向任务同步 | 在两个应用中处理同一组任务 | DidaSync 侧边栏 / 命令“手动双向同步” |
| 原生任务同步 | 希望在笔记中直接管理待办 | 设置 -> 同步 -> 启用原生任务同步 |
| 笔记待办块 | 按日期、清单、标签和任务名称筛选，也可列出不限日期的未完成任务 | 笔记正文右键 → 插入待办块 |
| 滴答笔记同步 | 保存手机闪念或滴答 NOTE | 设置 -> 同步 -> 启用滴答笔记同步 |
| 时间块、日历、番茄钟 | 安排一天、回顾进度、专注执行 | 任务侧边栏顶部入口 |
| MCP / AI | 让兼容 MCP 的 AI 协助管理任务 | 设置 -> MCP（桌面端） |

只需要几条任务时，直接从侧栏拖进笔记。要生成单独的日记或周报，在命令面板运行 **DidaSync: 生成汇总笔记**。详见[将任务写入笔记](./docs/USER_GUIDE_ZH.md#将任务写入笔记)。

## 3 步开始

1. [安装并启用插件](#安装)。
2. 打开 `设置 -> DidaSync -> OAuth`，完成 Dida365 或 TickTick 授权。
3. 点击功能区 DidaSync 图标，或运行 **打开滴答清单**，然后执行一次 **手动双向同步**。

日常使用建议在 `设置 -> 同步` 开启自动同步。

## 使用指南

完整操作与边界说明请阅读 [DidaSync 使用指南](./docs/USER_GUIDE_ZH.md)：

- [同步并组织任务](./docs/USER_GUIDE_ZH.md#同步并组织任务)
- [在 Markdown 中管理待办](./docs/USER_GUIDE_ZH.md#在-markdown-中管理待办)
- [将任务写入笔记](./docs/USER_GUIDE_ZH.md#将任务写入笔记)
- [同步滴答笔记](./docs/USER_GUIDE_ZH.md#同步滴答笔记)
- [安排、回顾与专注](./docs/USER_GUIDE_ZH.md#安排回顾与专注)
- [MCP / AI](./docs/USER_GUIDE_ZH.md#mcp--ai桌面端)

插件内也提供 **设置 -> DidaSync -> 指南**：按使用场景说明功能，并可直接跳转到相应设置。

## 安装

### 官方插件市场

1. 打开 Obsidian 的 `设置 -> 第三方插件`。
2. 点击 `浏览`，搜索 `DidaSync`。
3. 安装并启用插件。

![Obsidian 第三方插件市场中的 DidaSync](./assets/readme/zh/market.png)

### 手动安装

1. 从 [Releases](https://github.com/CYZice/Obsidian-DidaSync/releases) 下载最新的 `main.js`、`manifest.json` 和 `styles.css`。
2. 放入 `<vault>/.obsidian/plugins/didasync/`。
3. 在 Obsidian 设置中启用插件。

## 授权与隐私

- DidaSync 通过官方 OAuth 2.0 连接 Dida365 或 TickTick，不保存用户名或密码。
- OAuth token、MCP token 与插件设置均保存在本地 Obsidian 插件数据中。
- MCP 服务仅监听本机 `127.0.0.1`；请勿公开 token。
- 插件不上传遥测数据，也不包含广告。

授权失败、移动端手动授权或同步异常，请查看[使用指南中的常见问题](./docs/USER_GUIDE_ZH.md#常见问题)。

### 多设备同步时请排除 `.obsidian/plugins/didasync/data.json`

请在每台设备上单独授权。这个文件包含授权凭据、本地缓存和待同步操作。用 Syncthing 等工具同步整个仓库时，请将它加入忽略列表，避免多台设备互相覆盖或重复提交任务。切换设备前，请先完成同步，尤其是尚未上传的本地编辑。

## 支持

欢迎提交 [Issue](https://github.com/CYZice/Obsidian-DidaSync/issues) 或 Pull Request。

## 许可证

[MIT License](LICENSE)
