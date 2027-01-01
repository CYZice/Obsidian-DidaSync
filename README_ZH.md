<h1 align="center">DidaSync</h1>

<p align="center"><b>让滴答清单 / TickTick 的任务，自然进入 Obsidian。</b></p>

<p align="center">
在手机上记下待办，在 Obsidian 里安排日程、写项目笔记。日记和周报里引用的同一个任务，只需勾选一次。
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
| 在滴答清单 / TickTick 中快速记录任务和笔记。 | 在侧边栏或主工作区用日历和时间块安排任务。 | 将任务写入日记、周记或复盘笔记。 |

| 任务列表 | 日时间轴 |
| :--: | :--: |
| ![筛选到今天并展开子任务的任务列表](./assets/readme/zh/task-sidebar.png) | ![顶部显示全天任务、下方并排显示重叠时间块的日时间轴](./assets/readme/zh/time-block.png) |
| 按日期筛选，展开查看子任务。 | 在同一视图查看全天任务和已安排的时间块。 |

## 选择你的工作方式

### 同步任务

在侧边栏按清单整理任务，拖动任务调整顺序或归入父任务。日期、提醒和重复规则会与滴答清单 / TickTick 双向同步。想一边写笔记一边排日程，运行 **DidaSync: 在主工作区打开任务视图**，即可将日历和笔记并排显示。

### 在笔记和白板中处理待办

开启「原生任务同步」后，在笔记中输入 `- [ ]`，或在 Canvas 文本卡片中点击待办行末的加号，创建或关联滴答任务。在日记里改了标题、日期或优先级，周报里关联的同一任务也会更新。在白板上勾选任务，保存后笔记中的完成状态也会同步。

要创建子任务，先在「同步」设置中开启「根据缩进创建子任务」。关联父任务后，在它下方缩进一行待办，再选择创建滴答任务。

![任务写入笔记的设置](./assets/readme/zh/note-settings.png)

### 按月安排，按年回顾

周历、月历和年历都只显示或统计顶层任务。在周历或月历点开父任务，再点子任务计数即可展开。月历日期格放不下当天所有顶层任务时，点击「+N」查看完整列表。在年历勾选「显示已完成」，将鼠标悬停在高亮日期上，即可查看当天的待办和完成数量。

![十二月的待办和已完成任务](./assets/readme/zh/month.png)

在月历点开任务即可编辑，也可以从详情跳到关联笔记。文件引用只在详情里显示，月历格子把空间留给任务标题。

![从月历打开的任务详情，显示检查项、截止时间和关联笔记](./assets/readme/zh/month-task-detail.png)

![标出有任务日期的年历](./assets/readme/zh/year.png)

### 把闪念带回 Vault

每条滴答笔记（NOTE）都会同步为一个 Markdown 文件，方便在 Obsidian 中继续写作。若希望在任一端改名后另一端也跟着更新，可开启「双向同步笔记标题与文件名」。

## 功能一览

| 功能 | 何时使用 | 入口 |
| --- | --- | --- |
| 双向任务同步 | 在两个应用中处理同一组任务 | DidaSync 侧边栏 / 命令“手动双向同步” |
| 原生任务同步 | 在笔记或 Canvas 文本卡片中勾选任务 | 设置 -> 同步 -> 启用原生任务同步 |
| 笔记待办块 | 按日期、清单、标签和任务名称筛选，也可列出不限日期的未完成任务 | 笔记正文右键 → 插入待办块 |
| 滴答笔记同步 | 保存手机闪念或滴答 NOTE | 设置 -> 同步 -> 启用滴答笔记同步 |
| 时间块、日历、番茄钟 | 安排一天、回顾进度、专注执行 | 侧边栏或主工作区的任务视图 |
| MCP / AI | 让兼容 MCP 的 AI 协助管理任务 | 设置 -> MCP（桌面端） |

只需要几条任务，直接从侧栏拖进笔记。想让每篇日记显示它自己的安排，右键选择 **插入待办块**，日期选「跟随笔记日期」。块标题显示完成进度，点加号可按块内的日期和清单快速建任务。开启自动同步后，打开笔记时会按设定的同步间隔刷新。单击任务旁的链接图标即可编辑，按住 Ctrl（macOS 用 Cmd）单击可在侧边栏定位任务。

要按日、周、月、年或自定义范围生成单独的汇总笔记，在命令面板运行 **DidaSync: 生成汇总笔记**。详见[将任务写入笔记](./docs/USER_GUIDE_ZH.md#将任务写入笔记)。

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

如果 DidaSync 对你有帮助，欢迎在 [GitHub](https://github.com/CYZice/Obsidian-DidaSync) 上点个 Star。遇到问题或有改进建议，欢迎提交 [Issue](https://github.com/CYZice/Obsidian-DidaSync/issues) 或 Pull Request。

## 许可证

[MIT License](LICENSE)
