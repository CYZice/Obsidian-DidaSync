import { App, Editor, MarkdownView, normalizePath, Notice, TFile } from "obsidian";
import DidaSyncPlugin from "../main";
import { mergeCompletedTasks } from "../completedTaskCache";
import {
    DidaSyncBlockConfig,
    DidaSyncBlockRange,
    insertDidaSyncBlock,
    parseDidaSyncBlocks,
    collectBlockRows,
    generatedMarker,
    taskLinkId,
    refreshBlockRows,
    ParsedDidaSyncBlock,
    replaceDidaSyncBlockDeclaration
} from "../taskNoteBlock";
import { formatTaskLineFromTask, parseTaskLine } from "../taskLineFormat";
import {
    resolveTaskNoteContextFromFrontmatter,
    resolveTaskNoteContextFromLegacyDate,
    resolveTaskNoteContextFromLegacyFileName,
    resolveTaskNoteContextFromTitle,
    TaskNoteResolvedContext
} from "../taskNoteContext";
import {
    buildDefaultTaskNoteFileName,
    buildTaskNoteRelativePath,
    buildTaskNoteTargetFilePath,
    ensureMarkdownExtension,
    formatDateOnly,
    getTaskNotePathPattern,
    getTaskNoteWeekRange,
    getTaskNoteWeekStem,
    getTaskNoteWeekInfo,
    parseDateOnly,
    renderTaskNotePathPattern
} from "../taskNotePath";
import { DidaTask } from "../types";

export type TaskNoteSyncRangeType = "day" | "week" | "month" | "year" | "custom";

export interface TaskNoteSyncRange {
    type: TaskNoteSyncRangeType;
    startDate: string;
    endDate: string;
}

export interface TaskNoteSyncOptions {
    range: TaskNoteSyncRange;
    createNewFile?: boolean;
    projectScope?: "all" | "visible" | "custom";
    projectKeys?: string[];
}

export interface TaskNoteSyncResolvedContext {
    rangeType: TaskNoteSyncRangeType;
    baseDate: string;
    startDate: string;
    endDate: string;
}

export interface TaskNoteDidaBlockSummaryItem {
    blockIndex: number;
    declaration: string;
    lineIndex: number;
    title: string;
    header: string;
    isCallout: boolean;
    config: DidaSyncBlockConfig;
    rangeText: string;
    projectsText: string;
    error?: string;
}

export interface TaskNoteDidaBlockAnalysis {
    file: TFile;
    totalBlocks: number;
    validBlocks: number;
    invalidBlocks: number;
    items: TaskNoteDidaBlockSummaryItem[];
}

export interface SaveDidaBlockConfigOptions {
    blockIndex?: number;
    insertLine?: number;
    expectedDeclaration?: string;
    header: string;
    config: DidaSyncBlockConfig;
}

interface ParsedTaskBlock {
    hasHeader: boolean;
    headerLineIndex: number;
    insertLineIndex: number;
    existingTaskIds: Set<string>;
    existingTaskTitles: Set<string>;
    dateGroups: Map<string, { headerLineIndex: number; insertLineIndex: number }>;
    hasExistingContent: boolean;
}

export class TaskNoteSyncManager {
    app: App;
    plugin: DidaSyncPlugin;
    private refreshed = new WeakMap<TFile, number>();
    private refreshing = new WeakSet<TFile>();
    private linking = new Map<string, Promise<void>>();

    constructor(app: App, plugin: DidaSyncPlugin) {
        this.app = app;
        this.plugin = plugin;
    }

    async syncTasksToNote(options: TaskNoteSyncOptions) {
        try {
            const file = await this.resolveTargetFile(options);
            const targetHeader = this.plugin.settings.taskNoteSyncTargetBlockHeader;
            const isCallout = targetHeader.trim().startsWith(">");
            const tasks = await this.getTasksForRange(options.range, options.projectKeys || [], options.projectScope || "all");
            await this.smartAppendTasksToHeader(file, targetHeader, tasks, options.range, isCallout);
            await this.app.workspace.getLeaf(false).openFile(file);
        } catch (e) {
            console.error(e);
            new Notice(this.plugin.t("taskNote.failedDetail", { message: e instanceof Error ? e.message : this.plugin.t("error.unknown") }));
        }
    }

    hasTodoBlocks(content: string) {
        return content.includes("{") && this.parseBlocks(content.split(/\r?\n/)).length > 0;
    }

    private parseBlocks(lines: string[]) {
        return parseDidaSyncBlocks(lines, this.plugin.settings.taskNoteSyncTargetBlockHeader, this.plugin.settings.taskNoteSyncWeekStart);
    }

    editorFor(file: TFile): Editor | undefined {
        const active = this.app.workspace.getActiveViewOfType?.(MarkdownView);
        if (active?.file === file && active.getMode() === "source") return active.editor;
        for (const leaf of this.app.workspace.getLeavesOfType?.("markdown") || []) {
            const view = leaf.view;
            if (view instanceof MarkdownView && view.file === file && view.getMode() === "source") return view.editor;
        }
        return undefined;
    }

    // Never overwrite edits made while the task query was in flight.
    private async commitBlockEdit(file: TFile, original: string, next: string, editor?: Editor) {
        if (original === next) return;
        const changed = () => new Error(this.plugin.t("taskNote.changed"));
        if (editor) {
            if (this.editorFor(file) !== editor || editor.getValue() !== original) throw changed();
            let start = 0;
            let commonEnd = 0;
            while (original[start] === next[start]) start++;
            while (commonEnd < Math.min(original.length, next.length) - start &&
                original[original.length - commonEnd - 1] === next[next.length - commonEnd - 1]) commonEnd++;
            this.plugin.nativeTaskSyncManager?.remember(file, next);
            editor.replaceRange(next.slice(start, next.length - commonEnd), editor.offsetToPos(start), editor.offsetToPos(original.length - commonEnd));
        } else {
            await this.app.vault.process(file, current => {
                if (current !== original || this.editorFor(file)) throw changed();
                this.plugin.nativeTaskSyncManager?.remember(file, next);
                return next;
            });
        }
    }

    private async resolveBlockRange(file: TFile, block: ParsedDidaSyncBlock): Promise<DidaSyncBlockRange> {
        if (block.config.range !== "note") return block.range;
        const context = await this.resolveTargetContext(file);
        if (!context) throw new Error(this.plugin.t("taskActions.missingNoteDate"));
        return { type: context.rangeType, startDate: context.startDate, endDate: context.endDate };
    }

    async quickCreate(file: TFile, line: number, trigger: HTMLElement) {
        const read = async () => this.editorFor(file)?.getValue() ?? await this.app.vault.read(file);
        const original = await read();
        const block = this.parseBlocks(original.split(/\r?\n/)).find(item => item.lineIndex === line && !item.error);
        if (!block || !trigger.isConnected) return;
        const range = await this.resolveBlockRange(file, block);
        const projects = this.plugin.getAvailableProjectConfigs();
        const single = block.projectKeys.length === 1 ? block.projectKeys[0] : null;
        const project = projects.find(item => single && this.plugin.getProjectFilterKeyAliases(item.id, item.name).includes(single));
        const targetDate = range.startDate || await this.resolveTargetDate(file);
        this.plugin.openContextTaskComposer(async (title, selected, schedule) => {
            const current = await read();
            const declaration = original.split(/\r?\n/).slice(block.lineIndex, block.insertIndex).join("\n");
            const find = (lines: string[]) => {
                const matches = this.parseBlocks(lines).filter(item => !item.error &&
                    (block.config.blockId ? item.config.blockId === block.config.blockId
                        : lines.slice(item.lineIndex, item.insertIndex).join("\n") === declaration));
                return matches.length === 1 ? matches[0] : matches.find(item => item.lineIndex === line && !block.config.blockId);
            };
            if (!find(current.split(/\r?\n/))) throw new Error(this.plugin.t("taskNote.changed"));
            const eol = current.includes("\r\n") ? "\r\n" : "\n";
            const lines = current.split(eol);
            const target = find(lines)!;
            let blockId = target.config.blockId;
            if (!blockId || this.parseBlocks(lines).filter(item => item.config.blockId === blockId).length !== 1) {
                blockId = window.crypto.randomUUID();
                const header = target.hiddenConfig ? lines[target.lineIndex] : this.extractDidaBlockHeader(lines[target.lineIndex]);
                const updated = replaceDidaSyncBlockDeclaration(lines, target, header, { ...target.config, blockId });
                await this.commitBlockEdit(file, current, updated.join(eol), this.editorFor(file));
            }
            const task = await this.plugin.addTask(title, selected.name, selected.id, true, null, schedule, { path: file.path, blockId });
            if (!task.didaId) new Notice(this.plugin.t("taskActions.createdWithoutLink"));
        }, {
            projects,
            defaultProjectId: project?.id || "inbox",
            defaultDate: targetDate ? this.parseDateOnly(targetDate) : new Date(),
            triggerElement: trigger
        });
    }

    movePendingBlockTargets(oldPath: string, newPath: string) {
        let changed = false;
        for (const task of this.plugin.settings.tasks) {
            const target = task.pendingTodoBlock;
            if (!target || (target.path !== oldPath && !target.path.startsWith(oldPath + "/"))) continue;
            target.path = newPath + target.path.slice(oldPath.length);
            changed = true;
        }
        if (changed) void this.plugin.saveSettings().catch(console.warn);
    }

    finishTaskBlockLink(task: DidaTask) {
        if (!task.pendingTodoBlock || !task.didaId) return Promise.resolve();
        const existing = this.linking.get(task.id);
        if (existing) return existing;
        const run = this.writeTaskBlockLink(task, task.pendingTodoBlock, task.didaId)
            .catch(error => console.warn("DidaSync: todo block link is queued for retry", error))
            .finally(() => this.linking.delete(task.id));
        this.linking.set(task.id, run);
        return run;
    }

    private async writeTaskBlockLink(task: DidaTask, target: NonNullable<DidaTask["pendingTodoBlock"]>, remoteId: string) {
        const file = this.app.vault.getAbstractFileByPath(target.path);
        if (!(file instanceof TFile) || file.extension !== "md") {
            new Notice(this.plugin.t("taskActions.createdOutsideBlock"));
        } else {
            const editor = this.editorFor(file);
            const content = editor?.getValue() ?? await this.app.vault.read(file);
            const eol = content.includes("\r\n") ? "\r\n" : "\n";
            const lines = content.split(eol);
            const matches = this.parseBlocks(lines).filter(block => block.config.blockId === target.blockId);
            const block = matches.length === 1 ? matches[0] : undefined;
            if (!block || block.error) {
                new Notice(this.plugin.t("taskActions.createdOutsideBlock"));
            } else {
                const rows = collectBlockRows(lines, block);
                if (!rows.manualIds.has(remoteId)) {
                    const row = formatTaskLineFromTask(task, "", block.isCallout ? "> " : "", this.plugin.t("common.untitledTask"));
                    lines.splice(block.endIndex, 0, row);
                    // Promote a matching generated row rather than writing a second copy.
                    for (const i of [...rows.ownedLines].reverse()) {
                        if (taskLinkId(lines[i]) !== remoteId) continue;
                        lines.splice(i, 1);
                        if (/^(?:> ?)?### \d{4}-\d{2}-\d{2}$/.test(lines[i - 1]) && !rows.ownedLines.has(i + 1)) lines.splice(i - 1, 1);
                    }
                    const marker = block.startMarkerIndex + 1;
                    if (rows.owned.has(remoteId) && lines[marker]?.includes("<!-- didasync:generated ")) {
                        lines[marker] = generatedMarker([...rows.owned].filter(id => id !== remoteId), block.isCallout);
                    }
                    await this.commitBlockEdit(file, content, lines.join(eol), editor);
                }
                task.hasLink = true;
                task.linkPath = file.path;
                this.plugin.nativeTaskSyncManager?.links.invalidate(file);
            }
        }
        delete task.pendingTodoBlock;
        try {
            await this.plugin.saveSettings();
        } catch (error) {
            task.pendingTodoBlock = target;
            throw error;
        }
    }

    private async populateBlock(lines: string[], block: ParsedDidaSyncBlock, rows = collectBlockRows(lines, block)) {
        const tasks = await this.getTasksForRange(block.range, block.projectKeys, block.projectKeys.length ? "custom" : "all", true, block.config.includeCompleted !== false);
        const tags = new Set(block.config.tags?.map(tag => tag.toLowerCase()));
        const keyword = block.config.titleContains?.toLowerCase();
        const matches = block.config.titleRegex
            ? await this.matchTitles(block.config.titleRegex, tasks.map(task => task.title || ""))
            : null;
        const seen = new Set([...rows.manualIds, ...(block.config.excludedIds || [])]);
        const filtered = tasks.filter((task, index) => {
            if (task.pendingTodoBlock && !task.didaId) return false;
            if (tags.size && !task.tags?.some(tag => tags.has(tag.toLowerCase()))) return false;
            if (keyword && !task.title?.toLowerCase().includes(keyword)) return false;
            if (matches && !matches[index]) return false;
            if (block.config.includeCompleted === false && (task.status === 2 || task.completed)) return false;
            const id = task.didaId || task.id;
            if (!id || seen.has(id)) return false;
            seen.add(id);
            return true;
        });
        // History returned by the block query may not exist in the active task list.
        // Keep its remote ID and project so a later uncheck restores the same task.
        const completed = filtered.filter(task => task.didaId && task.status === 2);
        if (completed.length) {
            const settings = this.plugin.settings;
            settings.completedTasks = mergeCompletedTasks(settings.completedTasks || [], completed);
        }
        const generated = this.formatDidaBlockTasks(filtered, block.range, block.isCallout);
        return refreshBlockRows(lines, block, generated, rows.keep);
    }

    // Note content can supply a pathological pattern. Never run it on the editor thread.
    private async matchTitles(pattern: string, titles: string[]): Promise<boolean[]> {
        const source = 'onmessage = ({ data }) => { const re = new RegExp(data.pattern, "i"); postMessage(data.titles.map(title => re.test(title))); };';
        const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        let worker: Worker | undefined;
        let timer: number | undefined;
        try {
            const matcher = worker = new Worker(url);
            return await new Promise<boolean[]>((resolve, reject) => {
                const fail = () => reject(new Error(this.plugin.t("taskNote.regexFailed")));
                timer = window.setTimeout(fail, 1500);
                matcher.onerror = fail;
                matcher.onmessage = event => resolve(event.data);
                matcher.postMessage({ pattern, titles });
            });
        } finally {
            window.clearTimeout(timer);
            worker?.terminate();
            URL.revokeObjectURL(url);
        }
    }

    async refreshActiveBlocks(onOpen = false) {
        const file = this.app.workspace.getActiveFile();
        if (!(file instanceof TFile) || file.extension !== "md" || this.refreshing.has(file)) return;
        if (onOpen) {
            const settings = this.plugin.settings;
            if (!settings.autoSync || (settings.taskNoteSyncUseRemoteQuery && !settings.accessToken)) return;
            const last = this.refreshed.get(file);
            if (last && Date.now() - last < settings.syncInterval * 60000 &&
                new Date(last).toDateString() === new Date().toDateString()) return;
        }
        this.refreshing.add(file);
        try {
            await this.syncDidaBlocksInFile(file, undefined, true);
        } finally {
            this.refreshing.delete(file);
        }
    }

    async syncDidaBlocksInFile(file: TFile, lineIndex?: number, automatic = false) {
        if (!(file instanceof TFile) || file.extension !== "md") {
            new Notice(this.plugin.t("taskNote.requireMarkdown"));
            return;
        }
        try {
            const editor = this.editorFor(file);
            const content = editor?.getValue() ?? await this.app.vault.read(file);
            if (automatic && !content.includes("<!-- didasync:config ")) return;
            const eol = content.includes("\r\n") ? "\r\n" : "\n";
            let lines = content.split(eol);
            const blocks = this.parseBlocks(lines).filter(block =>
                (!automatic || block.hiddenConfig) && (lineIndex === undefined || block.lineIndex === lineIndex));
            let synced = 0;
            let failed = 0;
            let reason = "";
            let failedBlock = 0;
            for (let i = blocks.length - 1; i >= 0; i--) {
                const block = blocks[i];
                if (block.error) continue;
                try {
                    lines = await this.populateBlock(lines, { ...block, range: await this.resolveBlockRange(file, block) });
                    synced++;
                } catch (error) {
                    failed++;
                    failedBlock = i + 1;
                    reason = error instanceof Error ? error.message : this.plugin.t("error.unknown");
                    if (automatic) console.warn("DidaSync: skipped todo block", block.lineIndex + 1, reason);
                }
            }
            if (!synced && !failed) {
                if (!automatic) new Notice(this.plugin.t(blocks.length ? "taskNote.noBlocksSynced" : "taskNote.noBlocksInFile"));
                return;
            }
            if (automatic && this.app.workspace.getActiveFile() !== file) return;
            if (synced) await this.commitBlockEdit(file, content, lines.join(eol), editor);
            if (synced && !failed && lineIndex === undefined) this.refreshed.set(file, Date.now());
            if (!automatic) {
                const skipped = blocks.length - synced - failed;
                if (blocks.length === 1 && failed) {
                    new Notice(this.plugin.t("taskNote.blocksSyncFailed", { message: reason }));
                    return;
                }
                const configNotice = skipped ? this.plugin.t("taskNote.blocksSkipped", { count: skipped }) : "";
                const failureNotice = failed ? this.plugin.t("taskNote.blocksUnchanged", { count: failed, index: failedBlock, reason }) : "";
                new Notice(this.plugin.t("taskNote.blocksSynced", {
                    count: synced, skipped: configNotice + failureNotice
                }));
            }
        } catch (e) {
            if (automatic) console.warn("DidaSync: skipped todo refresh", e);
            else new Notice(this.plugin.t("taskNote.blocksSyncFailed", { message: e instanceof Error ? e.message : this.plugin.t("error.unknown") }));
        }
    }

    async analyzeDidaBlocksInFile(file: TFile | null): Promise<TaskNoteDidaBlockAnalysis | null> {
        if (!(file instanceof TFile) || file.extension !== "md") return null;

        const content = (this.editorFor(file)?.getValue() ?? await this.app.vault.read(file)).replace(/\r\n/g, "\n");
        const lines = content.endsWith("\n")
            ? content.slice(0, -1).split("\n")
            : content.split("\n");
        const blocks = this.parseBlocks(lines);
        const items = blocks.map((block, blockIndex) => ({
            blockIndex,
            declaration: lines.slice(block.lineIndex, block.insertIndex).join("\n"),
            lineIndex: block.lineIndex,
            title: lines[block.lineIndex]?.trim() || "",
            header: block.hiddenConfig ? lines[block.lineIndex] : this.extractDidaBlockHeader(lines[block.lineIndex] || ""),
            isCallout: block.isCallout,
            config: { ...block.config },
            rangeText: block.config.range === "note" ? this.plugin.t("taskActions.noteRange") : this.formatDidaBlockRange(block.range),
            projectsText: block.config.projects.length > 0 ? block.config.projects.join(", ") : this.plugin.t("settings.sync.scope.all"),
            error: block.error
        }));

        return {
            file,
            totalBlocks: blocks.length,
            validBlocks: items.filter((item) => !item.error).length,
            invalidBlocks: items.filter((item) => !!item.error).length,
            items
        };
    }

    async saveDidaBlockConfigInFile(file: TFile, options: SaveDidaBlockConfigOptions): Promise<TaskNoteDidaBlockAnalysis | null> {
        if (!(file instanceof TFile) || file.extension !== "md") return null;

        const editor = this.editorFor(file);
        const content = editor?.getValue() ?? await this.app.vault.read(file);
        const eol = content.includes("\r\n") ? "\r\n" : "\n";
        let lines = content.split(eol);
        const blocks = this.parseBlocks(lines);
        const header = options.header.trim() || "> [!todo]";
        const old = options.blockIndex === undefined ? undefined : blocks[options.blockIndex];
        const position = options.insertLine ?? editor?.getCursor().line;
        let index = position === undefined ? lines.length : Math.min(position, lines.length);
        if (options.blockIndex !== undefined) {
            if (!old || (options.expectedDeclaration && lines.slice(old.lineIndex, old.insertIndex).join("\n") !== options.expectedDeclaration)) {
                throw new Error(this.plugin.t("taskNote.changed"));
            }
            index = old.lineIndex;
            lines = replaceDidaSyncBlockDeclaration(lines, old, header, options.config);
        } else {
            const parent = blocks.find(b => b.lineIndex <= index && index < b.endIndex);
            if (parent) index = parent.endIndex;
            if (index > 0 && lines[index - 1].trim()) lines.splice(index++, 0, "");
            if (index === lines.length || lines[index].trim()) lines.splice(index, 0, "");
            lines = insertDidaSyncBlock(lines, index, { header, config: options.config });
        }
        const block = this.parseBlocks(lines).find(b => b.lineIndex === index);
        if (!block || block.error) throw new Error(this.plugin.t("taskNote.invalidBlock"));
        const rows = old ? collectBlockRows(content.split(eol), old) : undefined;
        lines = await this.populateBlock(lines, { ...block, range: await this.resolveBlockRange(file, block) }, rows);
        await this.commitBlockEdit(file, content, lines.join(eol), editor);
        if (editor && !old) {
            const inserted = this.parseBlocks(lines).find(b => b.lineIndex === index);
            if (inserted) editor.setCursor({ line: inserted.endIndex, ch: 0 });
        }
        return await this.analyzeDidaBlocksInFile(file);
    }

    async resolveTargetFile(options: TaskNoteSyncOptions): Promise<TFile> {
        const path = options.createNewFile
            ? await this.buildUniqueTargetFilePath(options.range)
            : this.buildTargetFilePath(options.range);
        return await this.ensureMarkdownFile(path, this.buildInitialContent(options.range));
    }

    async getTasksForRange(range: DidaSyncBlockRange, projectKeys: string[] = [], projectScope: "all" | "visible" | "custom" = "all", requireComplete = false, includeCompleted = true): Promise<DidaTask[]> {
        const shouldFilterProjects = projectScope !== "all";
        const normalizedProjectKeys = Array.isArray(projectKeys) ? projectKeys.filter(Boolean) : [];
        if (shouldFilterProjects && normalizedProjectKeys.length === 0) return [];

        if (requireComplete && this.plugin.settings.taskNoteSyncUseRemoteQuery && !this.plugin.settings.accessToken) {
            throw new Error(this.plugin.t("error.oauthRequired"));
        }
        if (this.plugin.settings.taskNoteSyncUseRemoteQuery && this.plugin.settings.accessToken) {
            try {
                const dates: { startDate?: string; endDate?: string } = {};
                if (range.type !== "all") {
                    const end = this.parseDateOnly(range.endDate);
                    end.setHours(23, 59, 59, 999);
                    dates.startDate = this.plugin.formatDidaDateTime(this.parseDateOnly(range.startDate));
                    dates.endDate = this.plugin.formatDidaDateTime(end);
                }
                const projectIds = shouldFilterProjects
                    ? normalizedProjectKeys
                        .filter((key) => key.startsWith("id:"))
                        .map((key) => key.substring(3))
                        .filter(Boolean)
                    : [];
                const remoteTasks = await this.plugin.apiClient.filterTasks({
                    projectIds,
                    ...dates,
                    status: includeCompleted && range.type !== "all" ? [0, 2] : [0]
                });
                // A full filter page may be truncated. Never replace a block with a partial result.
                if (requireComplete && remoteTasks?.length >= 200) throw new Error(this.plugin.t("taskNote.narrowFilter"));
                if (requireComplete && !Array.isArray(remoteTasks)) throw new Error(this.plugin.t("taskNote.invalidResponse"));
                const normalized = Array.isArray(remoteTasks)
                    ? remoteTasks.map((task) => this.plugin.normalizeRemoteTask(task))
                    : [];
                if (requireComplete) return this.selectTasksForRange(normalized, range, normalizedProjectKeys, shouldFilterProjects);
                const remoteIds = new Set(normalized.flatMap((task) => [task.id, task.didaId].filter(Boolean)));
                const localPending = (this.plugin.settings.tasks || [])
                    .filter((task) => task.status !== 2 && !remoteIds.has(task.id) && !remoteIds.has(task.didaId));
                return this.selectTasksForRange([...normalized, ...localPending], range, normalizedProjectKeys, shouldFilterProjects);
            } catch (e) {
                if (requireComplete) throw e;
                console.error(e);
                new Notice(this.plugin.t("taskNote.remoteQueryFailed"));
            }
        }
        return this.selectTasksForRange(this.plugin.settings.tasks || [], range, normalizedProjectKeys, shouldFilterProjects);
    }

    buildInitialContent(range: TaskNoteSyncRange): string {
        return [
            "---",
            `didaSyncRangeType: ${range.type}`,
            `didaSyncStartDate: ${range.startDate}`,
            `didaSyncEndDate: ${range.endDate}`,
            "---",
            `# ${this.getRangeTitle(range)}`,
            "",
            this.plugin.settings.taskNoteSyncTargetBlockHeader,
            ""
        ].join("\n");
    }

    buildTargetFilePath(range: TaskNoteSyncRange): string {
        return buildTaskNoteTargetFilePath(range, {
            rootFolder: this.plugin.settings.taskNoteSyncFolder || "DidaSync",
            weekStart: this.plugin.settings.taskNoteSyncWeekStart || "monday",
            pathPatterns: this.plugin.settings.taskNoteSyncPathPatterns
        });
    }

    buildRelativeTargetPath(range: TaskNoteSyncRange): string {
        return buildTaskNoteRelativePath(range, {
            weekStart: this.plugin.settings.taskNoteSyncWeekStart || "monday",
            pathPatterns: this.plugin.settings.taskNoteSyncPathPatterns
        });
    }

    async buildUniqueTargetFilePath(range: TaskNoteSyncRange): Promise<string> {
        const basePath = this.buildTargetFilePath(range);
        const normalizedPath = normalizePath(basePath.endsWith(".md") ? basePath : `${basePath}.md`);
        if (!this.app.vault.getAbstractFileByPath(normalizedPath)) return normalizedPath;

        const stem = normalizedPath.slice(0, -3);
        for (let i = 2; i < 1000; i++) {
            const candidate = `${stem}-${i}.md`;
            if (!this.app.vault.getAbstractFileByPath(candidate)) return candidate;
        }
        return `${stem}-${Date.now()}.md`;
    }

    buildTargetFileName(range: TaskNoteSyncRange): string {
        return buildDefaultTaskNoteFileName(range, this.plugin.settings.taskNoteSyncWeekStart || "monday");
    }

    getPathPatternForRange(range: TaskNoteSyncRange): string {
        return getTaskNotePathPattern(range.type, this.plugin.settings.taskNoteSyncPathPatterns);
    }

    renderPathPattern(range: TaskNoteSyncRange, pattern: string): string {
        return renderTaskNotePathPattern(range, pattern, this.plugin.settings.taskNoteSyncWeekStart || "monday");
    }

    ensureMarkdownExtension(path: string): string {
        return ensureMarkdownExtension(path);
    }

    async ensureMarkdownFile(path: string, initialContent: string): Promise<TFile> {
        const normalizedPath = normalizePath(path.endsWith(".md") ? path : `${path}.md`);
        const pathParts = normalizedPath.split("/").filter(Boolean);
        const folderParts = pathParts.slice(0, -1);
        let currentPath = "";
        for (const part of folderParts) {
            currentPath = currentPath ? `${currentPath}/${part}` : part;
            const folderPath = normalizePath(currentPath);
            if (!this.app.vault.getAbstractFileByPath(folderPath)) {
                await this.app.vault.createFolder(folderPath);
            }
        }

        const existingFile = this.app.vault.getAbstractFileByPath(normalizedPath);
        if (existingFile instanceof TFile) return existingFile;
        return await this.app.vault.create(normalizedPath, initialContent);
    }

    async smartAppendTasksToHeader(file: TFile, targetHeader: string, fetchedTasks: DidaTask[], range: TaskNoteSyncRange, isCallout: boolean) {
        await this.app.vault.process(file, (data) => {
            const lines = data.split("\n");
            let parsed = this.parseExistingTaskBlock(lines, targetHeader);

            if (!parsed.hasHeader) {
                if (lines.length > 0 && lines[lines.length - 1].trim() !== "") lines.push("");
                lines.push(targetHeader);
                parsed = this.parseExistingTaskBlock(lines, targetHeader);
            }

            const tasksToAppend = this.filterNewTasks(fetchedTasks, parsed);
            const taskPrefix = isCallout ? "> - " : "- ";

            if (tasksToAppend.length === 0) {
                if (fetchedTasks.length === 0 && !parsed.hasExistingContent) {
                    lines.splice(parsed.insertLineIndex, 0, this.plugin.t("taskNote.noPendingTaskLine", { prefix: taskPrefix }));
                    new Notice(this.plugin.t("taskNote.noPendingTasksInRange"));
                    return lines.join("\n");
                }
                new Notice(this.plugin.t("taskNote.noNewTasks"));
                return lines.join("\n");
            }

            if (range.startDate === range.endDate) {
                const newLines = this.formatTasks(tasksToAppend, range.startDate, taskPrefix);
                lines.splice(parsed.insertLineIndex, 0, ...newLines);
            } else {
                this.insertGroupedTasks(lines, parsed, tasksToAppend, taskPrefix, isCallout);
            }
            new Notice(this.plugin.t("taskNote.syncedNewTasks", { count: tasksToAppend.length }));
            return lines.join("\n");
        });
    }

    filterNewTasks(fetchedTasks: DidaTask[], parsed: ParsedTaskBlock): DidaTask[] {
        const tasksToAppend: DidaTask[] = [];
        for (const task of fetchedTasks) {
            const didaId = task.didaId || task.id;
            const title = this.normalizeTitle(task.title);
            if (didaId && parsed.existingTaskIds.has(didaId)) continue;
            if (parsed.existingTaskTitles.has(title)) continue;
            tasksToAppend.push(task);
        }
        return tasksToAppend;
    }

    parseExistingTaskBlock(lines: string[], headerPattern: string): ParsedTaskBlock {
        const managed = new Set(this.parseBlocks(lines).map(block => block.lineIndex));
        const headerIndex = lines.findIndex((line, i) => !managed.has(i) && line.trim().startsWith(headerPattern.trim()));
        if (headerIndex === -1) {
            return {
                hasHeader: false,
                headerLineIndex: -1,
                insertLineIndex: -1,
                existingTaskIds: new Set(),
                existingTaskTitles: new Set(),
                dateGroups: new Map(),
                hasExistingContent: false
            };
        }

        const existingTaskIds = new Set<string>();
        const existingTaskTitles = new Set<string>();
        const dateGroups = new Map<string, { headerLineIndex: number; insertLineIndex: number }>();
        let insertLineIndex = headerIndex + 1;
        let hasExistingContent = false;
        let currentDateGroup: string | null = null;
        let currentDateGroupHasTasks = false;

        for (let i = headerIndex + 1; i < lines.length; i++) {
            const line = lines[i];
            const trimmed = line.trim();
            if (managed.has(i) || this.isBlockBoundary(trimmed, headerPattern)) break;

            const dateGroup = this.extractDateGroup(trimmed);
            if (dateGroup) {
                currentDateGroup = dateGroup;
                currentDateGroupHasTasks = false;
                dateGroups.set(dateGroup, { headerLineIndex: i, insertLineIndex: i + 1 });
                hasExistingContent = true;
            } else if (this.isTaskLine(trimmed)) {
                const id = this.extractDidaId(trimmed);
                if (id) existingTaskIds.add(id);
                const title = this.extractTaskTitle(trimmed);
                if (title) existingTaskTitles.add(title);
                hasExistingContent = true;
                insertLineIndex = i + 1;
                if (currentDateGroup) {
                    currentDateGroupHasTasks = true;
                    const group = dateGroups.get(currentDateGroup);
                    if (group) group.insertLineIndex = i + 1;
                }
            } else if (trimmed !== "") {
                hasExistingContent = true;
                if (currentDateGroup && !currentDateGroupHasTasks) {
                    const group = dateGroups.get(currentDateGroup);
                    if (group) group.insertLineIndex = i;
                }
            }
        }

        return {
            hasHeader: true,
            headerLineIndex: headerIndex,
            insertLineIndex,
            existingTaskIds,
            existingTaskTitles,
            dateGroups,
            hasExistingContent
        };
    }

    isTaskLine(line: string): boolean {
        return !!parseTaskLine(line) || /^(\s*>\s*)*\s*[-*]\s\[.\]/.test(line);
    }

    isBlockBoundary(trimmedLine: string, headerPattern: string): boolean {
        if (trimmedLine.startsWith("> ### ")) return false;
        if (/^#{3,}\s+\d{4}-\d{2}-\d{2}/.test(trimmedLine)) return false;
        if (headerPattern.trim().startsWith(">")) return !trimmedLine.startsWith(">");
        return trimmedLine.startsWith("#");
    }

    extractDateGroup(line: string): string | null {
        const match = line.match(/^(?:>\s*)?#{3,}\s+(\d{4}-\d{2}-\d{2})(?:\s|$)/);
        return match ? match[1] : null;
    }

    extractDidaId(line: string): string | null {
        const match = line.match(/didaId=([^&\)]+)/);
        return match ? match[1] : null;
    }

    extractTaskTitle(line: string): string {
        const parsed = parseTaskLine(line);
        if (parsed) return this.normalizeTitle(parsed.title);
        let text = line.replace(/^(\s*>)?\s*[-*]\s\[.\]\s*/, "");
        text = text.replace(/\[[^\]]*Dida\]\(obsidian:\/\/dida-task\?didaId=[^\)]*\).*/, "");
        text = text.replace(/\s+\d{4}-\d{2}-\d{2}\s*$/, "");
        return this.normalizeTitle(text);
    }

    async resolveTargetContext(file: TFile): Promise<TaskNoteSyncResolvedContext | null> {
        const cache = this.app.metadataCache.getFileCache(file);
        const frontmatterContext = resolveTaskNoteContextFromFrontmatter(cache?.frontmatter);
        if (frontmatterContext) return this.toResolvedContext(frontmatterContext);

        const content = await this.app.vault.cachedRead(file);
        const titleContext = this.parseRangeContextFromContent(content);
        if (titleContext) return titleContext;

        const fileNameContext = resolveTaskNoteContextFromLegacyFileName(file.basename);
        if (fileNameContext) return this.toResolvedContext(fileNameContext);

        const legacyDateContext = resolveTaskNoteContextFromLegacyDate(cache?.frontmatter?.date || cache?.frontmatter?.data);
        if (legacyDateContext) return this.toResolvedContext(legacyDateContext);

        return null;
    }

    async resolveTargetDate(file: TFile): Promise<string | null> {
        const context = await this.resolveTargetContext(file);
        return context ? context.baseDate : null;
    }

    createRange(type: TaskNoteSyncRangeType, baseDate: string, endDate?: string): TaskNoteSyncRange {
        const base = this.parseDateOnly(baseDate);
        if (type === "day") return { type, startDate: baseDate, endDate: baseDate };
        if (type === "week") {
            return { type, ...getTaskNoteWeekRange(baseDate, this.plugin.settings.taskNoteSyncWeekStart || "monday") };
        }
        if (type === "month") {
            const start = new Date(base.getFullYear(), base.getMonth(), 1);
            const end = new Date(base.getFullYear(), base.getMonth() + 1, 0);
            return { type, startDate: this.formatDateOnly(start), endDate: this.formatDateOnly(end) };
        }
        if (type === "year") {
            return { type, startDate: `${base.getFullYear()}-01-01`, endDate: `${base.getFullYear()}-12-31` };
        }

        const start = this.parseDateOnly(baseDate);
        const end = this.parseDateOnly(endDate || baseDate);
        if (end.getTime() < start.getTime()) {
            return { type, startDate: this.formatDateOnly(end), endDate: this.formatDateOnly(start) };
        }
        return { type, startDate: this.formatDateOnly(start), endDate: this.formatDateOnly(end) };
    }

    selectTasksForRange(tasks: DidaTask[], range: DidaSyncBlockRange, projectKeys: string[] = [], shouldFilterProjects = false): DidaTask[] {
        const start = range.type === "all" ? null : this.parseDateOnly(range.startDate).getTime();
        const end = range.type === "all" ? null : this.parseDateOnly(range.endDate).getTime();
        return tasks
            .filter(task => {
                if (shouldFilterProjects && !this.matchesProjectFilter(task, projectKeys)) return false;
                const taskDate = this.getTaskLocalDate(task);
                if (start === null || end === null) return task.status !== 2 && !task.completed;
                if (!taskDate) return false;
                const time = this.parseDateOnly(taskDate).getTime();
                return time >= start && time <= end;
            })
            .sort((a, b) => {
                const da = this.getTaskLocalDate(a) || "";
                const db = this.getTaskLocalDate(b) || "";
                if (da !== db) return da.localeCompare(db);
                return (a.title || "").localeCompare(b.title || "");
            });
    }

    matchesProjectFilter(task: DidaTask, projectKeys: string[]) {
        if (!Array.isArray(projectKeys) || projectKeys.length === 0) return false;
        const info = this.plugin.resolveTaskProjectInfo(task);
        return this.plugin.getProjectFilterKeyAliases(info.id, info.name).some((key) => projectKeys.includes(key));
    }

    getTaskLocalDate(task: DidaTask): string | null {
        const dateStr = task.dueDate || task.startDate;
        if (!dateStr) return null;
        const date = new Date(dateStr);
        if (isNaN(date.getTime())) return null;
        return this.formatDateOnly(date);
    }

    formatGroupedTasks(tasks: DidaTask[], taskPrefix: string, isCallout: boolean): string[] {
        const lines: string[] = [];
        let currentDate = "";
        for (const task of tasks) {
            const taskDate = this.getTaskLocalDate(task);
            if (!taskDate) continue;
            if (taskDate !== currentDate) {
                currentDate = taskDate;
                lines.push(`${isCallout ? "> " : ""}### ${taskDate}`);
            }
            lines.push(...this.formatTasks([task], taskDate, taskPrefix));
        }
        return lines;
    }

    insertGroupedTasks(lines: string[], parsed: ParsedTaskBlock, tasks: DidaTask[], taskPrefix: string, isCallout: boolean) {
        const tasksByDate = new Map<string, DidaTask[]>();
        for (const task of tasks) {
            const taskDate = this.getTaskLocalDate(task);
            if (!taskDate) continue;
            if (!tasksByDate.has(taskDate)) tasksByDate.set(taskDate, []);
            tasksByDate.get(taskDate)!.push(task);
        }

        const insertions: Array<{ index: number; taskDate: string; lines: string[] }> = [];
        for (const [taskDate, dateTasks] of tasksByDate.entries()) {
            const existingGroup = parsed.dateGroups.get(taskDate);
            if (existingGroup) {
                insertions.push({
                    index: existingGroup.insertLineIndex,
                    taskDate,
                    lines: this.formatTasks(dateTasks, taskDate, taskPrefix)
                });
            } else {
                insertions.push({
                    index: parsed.insertLineIndex,
                    taskDate,
                    lines: [
                        `${isCallout ? "> " : ""}### ${taskDate}`,
                        ...this.formatTasks(dateTasks, taskDate, taskPrefix)
                    ]
                });
            }
        }

        insertions
            .sort((a, b) => {
                if (a.index !== b.index) return b.index - a.index;
                return b.taskDate.localeCompare(a.taskDate);
            })
            .forEach((insertion) => {
                lines.splice(insertion.index, 0, ...insertion.lines);
            });
    }

    formatTasks(tasks: DidaTask[], targetDate: string, prefix: string): string[] {
        if (tasks.length === 0) return [this.plugin.t("taskNote.noPendingTaskLine", { prefix })];

        return tasks.map(task => {
            const quotePrefix = prefix.trimStart().startsWith(">") ? "> " : "";
            const normalizedTask = {
                ...task,
                title: this.normalizeTitle(task.title),
                didaId: task.didaId || task.id,
                dueDate: task.dueDate || task.startDate || `${targetDate}T00:00:00+0800`,
                startDate: task.startDate || task.dueDate || `${targetDate}T00:00:00+0800`,
                isAllDay: task.isAllDay !== false,
                status: task.status === 2 || task.completed === true ? 2 : 0
            };
            return formatTaskLineFromTask(normalizedTask as DidaTask, "", quotePrefix, this.plugin.t("common.untitledTask"));
        });
    }

    formatDidaBlockTasks(tasks: DidaTask[], range: DidaSyncBlockRange, isCallout: boolean): string[] {
        const taskPrefix = isCallout ? "> - " : "- ";
        if (!tasks.length) return [];
        if (range.type === "all") return tasks.map(task => formatTaskLineFromTask(task, "", isCallout ? "> " : "", this.plugin.t("common.untitledTask")));
        if (range.startDate === range.endDate) return this.formatTasks(tasks, range.startDate, taskPrefix);
        return this.formatGroupedTasks(tasks, taskPrefix, isCallout);
    }

    formatDidaBlockRange(range: DidaSyncBlockRange): string {
        if (range.type === "all") return this.plugin.t("taskNote.allPending");
        return range.startDate === range.endDate
            ? range.startDate
            : `${range.startDate} ~ ${range.endDate}`;
    }

    extractDidaBlockHeader(line: string): string {
        const trimmed = (line || "").trim();
        const jsonIndex = trimmed.indexOf("{");
        return jsonIndex >= 0 ? trimmed.slice(0, jsonIndex).trim() : trimmed;
    }

    getRangeTitle(range: TaskNoteSyncRange): string {
        if (range.type === "day") return range.startDate;
        if (range.type === "week") return this.getWeekStem(range.startDate);
        if (range.type === "month") return range.startDate.slice(0, 7);
        if (range.type === "year") return range.startDate.slice(0, 4);
        return `${range.startDate} to ${range.endDate}`;
    }

    getWeekStem(dateStr: string): string {
        return getTaskNoteWeekStem(dateStr, this.plugin.settings.taskNoteSyncWeekStart || "monday");
    }

    getWeekPatternInfo(dateStr: string): { year: number; week: number } {
        return getTaskNoteWeekInfo(dateStr, this.plugin.settings.taskNoteSyncWeekStart || "monday");
    }

    parseDateOnly(dateStr: string): Date {
        return parseDateOnly(dateStr);
    }

    formatDateOnly(date: Date): string {
        return formatDateOnly(date);
    }

    parseRangeContextFromContent(content: string): TaskNoteSyncResolvedContext | null {
        const match = content.match(/^#\s+(.+)$/m);
        if (!match) return null;
        const context = resolveTaskNoteContextFromTitle(match[1].trim(), this.plugin.settings.taskNoteSyncWeekStart || "monday");
        return context ? this.toResolvedContext(context) : null;
    }

    toResolvedContext(context: TaskNoteResolvedContext): TaskNoteSyncResolvedContext {
        return {
            rangeType: context.rangeType,
            baseDate: context.baseDate,
            startDate: context.startDate,
            endDate: context.endDate
        };
    }

    normalizeTitle(title: string): string {
        return (title || "").replace(/\n/g, " ").trim();
    }
}
