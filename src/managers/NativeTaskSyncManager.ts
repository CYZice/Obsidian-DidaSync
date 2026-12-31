import { collectBlockRows, maskMarkdownCode, parseDidaSyncBlocks, replaceDidaSyncBlockDeclaration, taskLinkId } from "../taskNoteBlock";
import { cardTexts, updateCards } from "../editor/CanvasTasks";
import DidaSyncPlugin from "../main";
import type { TFile } from "obsidian";
import { formatTaskLine, parseTaskLine, TaskLineMetadata } from "../taskLineFormat";
import { TaskLinkIndex } from "../sync/TaskLinkIndex";
import type { DidaTask } from "../types";

type LinkCounts = Map<string, { rows: NativeTask[]; checked: number }>;

export interface NativeTask {
    id: string;
    title: string;
    isCompleted: boolean;
    didaId: string | null;
    filePath: string;
    lineNumber: number;
    originalLine: string;
    indent: string;
    parentLineNumber: number | null;
    hasLink: boolean;
    taskDate: string | null;
    startDate: string | null;
    dueDate: string | null;
    isAllDay: boolean;
    priority: number;
    repeatFlag: string | null;
}

type ReferenceUpdates = ReadonlyMap<string, number | null | TaskLineMetadata>;

export class NativeTaskSyncManager {
    private snapshots = new WeakMap<TFile, LinkCounts>();
    readonly links: TaskLinkIndex;
    private pending = new Map<string, number>();
    private edits = new Map<string, { timer: number; patch: Partial<DidaTask> }>();
    private writes = Promise.resolve(0);

    dispose() {
        for (const timer of this.pending.values()) window.clearTimeout(timer);
        this.pending.clear();
        for (const edit of this.edits.values()) window.clearTimeout(edit.timer);
        this.edits.clear();
    }

    private linkedCounts(file: TFile, content: string) {
        const counts: LinkCounts = new Map();
        if (!content.includes("obsidian://dida-task?")) return counts;
        const texts = file.extension === "canvas" ? cardTexts(content) : [content];
        for (const row of texts.flatMap(text => this.detectNativeTasks(text, file.path))) {
            if (!row.didaId) continue;
            const entry = counts.get(row.didaId) || { rows: [], checked: 0 };
            entry.rows.push(row);
            if (row.isCompleted) entry.checked++;
            counts.set(row.didaId, entry);
        }
        return counts;
    }

    remember(file: TFile, content: string) {
        this.snapshots.set(file, this.linkedCounts(file, content));
    }

    async seed(file: TFile) {
        // file-open can arrive while the source editor still contains an empty document.
        const before = this.snapshots.get(file);
        const editor = file.extension === "md" ? this.plugin.taskNoteSyncManager.editorFor(file) : undefined;
        const content = editor?.getValue() || await this.plugin.app.vault.cachedRead(file);
        if (before === this.snapshots.get(file)) this.remember(file, content);
    }

    // Only an actual checkbox transition is an edit. Pasting, moving or
    // removing a reference must never toggle a task based on a stale copy.
    observe(file: TFile, content: string, editorChange = false) {
        const before = this.snapshots.get(file);
        const after = this.linkedCounts(file, content);
        this.snapshots.set(file, after);
        if (!before || !this.plugin.settings.enableNativeTaskSync) return;
        for (const [id, next] of after) {
            const old = before.get(id);
            if (!old || next.rows.length !== old.rows.length) continue;
            if (editorChange) {
                const changed = next.rows.filter((row, i) => row.originalLine !== old.rows[i].originalLine);
                if (changed.length === 1) this.queueEdit(id, old.rows[next.rows.indexOf(changed[0])], changed[0]);
            }
            if (next.checked === old.checked) continue;
            const status = next.checked > old.checked ? 2 : 0;
            window.clearTimeout(this.pending.get(id));
            this.pending.set(id, window.setTimeout(() => {
                this.pending.delete(id);
                if (this.plugin.settings.enableNativeTaskSync) {
                    void this.plugin.applyLinkedStatus(id, status).catch(error => console.warn("DidaSync: checkbox sync failed", error));
                }
            }, 300));
        }
    }

    private queueEdit(id: string, old: NativeTask, next: NativeTask) {
        const patch: Partial<DidaTask> = {};
        if (old.title !== next.title) patch.title = next.title;
        if (old.priority !== next.priority) patch.priority = next.priority;
        if (old.startDate !== next.startDate || old.dueDate !== next.dueDate || old.isAllDay !== next.isAllDay) {
            Object.assign(patch, { startDate: next.startDate, dueDate: next.dueDate, isAllDay: next.isAllDay });
        }
        if (old.repeatFlag !== next.repeatFlag) patch.repeatFlag = next.repeatFlag || "";
        if (!Object.keys(patch).length) return;
        const previous = this.edits.get(id);
        window.clearTimeout(previous?.timer);
        const merged = { ...previous?.patch, ...patch };
        const timer = window.setTimeout(() => {
            this.edits.delete(id);
            const task = this.plugin.settings.tasks.find(item => item.didaId === id);
            if (task && this.plugin.settings.enableNativeTaskSync) {
                void this.plugin.saveLinkedTask(task, merged).catch(error => console.warn("DidaSync: task edit failed", error));
            }
        }, 650);
        this.edits.set(id, { timer, patch: merged });
    }

    projectStatuses(statuses: Map<string, number | null>) {
        return this.project(statuses);
    }

    projectTask(task: DidaTask, title = true, schedule = true) {
        return this.projectTasks([{ task, title, schedule }], false);
    }

    projectTasks(changes: { task: DidaTask; title: boolean; schedule: boolean }[], requireAll = true) {
        const updates = new Map<string, TaskLineMetadata>();
        for (const { task, title, schedule } of changes) {
            if (!task.didaId) continue;
            const metadata: TaskLineMetadata = {};
            if (title) metadata.title = task.title.replace(/[\r\n]+/g, " ");
            if (schedule) Object.assign(metadata, {
                startDate: task.startDate || null, dueDate: task.dueDate || null, isAllDay: task.isAllDay,
                priority: task.priority || 0, repeatFlag: task.repeatFlag || null, projectName: task.projectName
            });
            updates.set(task.didaId, metadata);
        }
        return this.project(updates, requireAll);
    }

    private project(updates: ReferenceUpdates, requireAll = false) {
        if (!updates.size) return Promise.resolve(0);
        const run = () => this.writeReferences(updates, requireAll);
        this.writes = this.writes.then(run, run);
        return this.writes;
    }

    unlink(id: string) {
        return this.project(new Map([[id, { didaId: null }]]));
    }

    unlinkFromFile(id: string, file: TFile) {
        const run = () => this.writeReferences(new Map([[id, { didaId: null }]]), true, file);
        this.writes = this.writes.then(run, run);
        return this.writes;
    }

    private transformReferences(content: string, file: TFile, updates: ReferenceUpdates, detach = false) {
        const eol = content.includes("\r\n") ? "\r\n" : "\n";
        const lines = content.split(eol);
        const changes = [];
        for (const row of detach ? [] : this.detectNativeTasks(content, file.path)) {
            if (!row.didaId) continue;
            const update = updates.get(row.didaId);
            if (update === undefined) continue;
            const checkbox = typeof update === "number";
            if (checkbox && (this.pending.has(row.didaId) || row.isCompleted === (update === 2))) continue;
            const line = lines[row.lineNumber];
            const start = checkbox ? line.indexOf("[") + 1 : 0;
            const end = checkbox ? start + 1 : line.replace(/\r$/, "").length;
            let text: string;
            if (checkbox) {
                text = update === 2 ? "x" : " ";
            } else if (update?.didaId === null) {
                text = line.slice(0, end).replace(/[ \t]*\[[^\]]*Dida[^\]]*\]\(obsidian:\/\/dida-task\?didaId=[a-zA-Z0-9]+\)/, "");
            } else {
                const metadata = update ? { ...update } : { didaId: null, disconnected: true };
                if (!line.includes("^[")) delete metadata.projectName;
                text = formatTaskLine(line.slice(0, end), metadata, this.plugin.t("common.untitledTask"));
            }
            if (text === line.slice(start, end)) continue;
            lines[row.lineNumber] = line.slice(0, start) + text + line.slice(end);
            changes.push({ from: { line: row.lineNumber, ch: start }, to: { line: row.lineNumber, ch: end }, text });
        }
        if (detach) {
            const searchable = maskMarkdownCode(content).split(eol);
            for (let index = 0; index < lines.length; index++) {
                const original = lines[index];
                let text = original;
                let disconnected = false;
                for (const match of [...searchable[index].matchAll(/\[([^\]]*)\]\(obsidian:\/\/dida-task\?didaId=([^)&\s]+)\)/g)].reverse()) {
                    let id: string;
                    try { id = decodeURIComponent(match[2]); } catch { continue; }
                    if (!updates.has(id)) continue;
                    const offset = match.index!;
                    const label = original.slice(offset + 1, offset + 1 + match[1].length);
                    const taskLink = /Dida/.test(label) && /^\s*(?:>\s*)*-\s*\[[ xX]\]\s/.test(original);
                    const prefix = text.slice(0, offset);
                    text = (taskLink ? prefix.trimEnd() : prefix + label.replace(/^@@/, "")) + text.slice(offset + match[0].length);
                    disconnected ||= taskLink;
                }
                if (text === original) continue;
                if (disconnected) text = text.replace(/(\s+\^[\w-]+)?\s*$/, " 🗑️$1");
                changes.push({ from: { line: index, ch: 0 }, to: { line: index, ch: original.length }, text });
                lines[index] = text;
            }
        }
        if (detach && file.extension === "md" && changes.length) {
            const original = content.split(eol);
            const blocks = parseDidaSyncBlocks(original, this.plugin.settings.taskNoteSyncTargetBlockHeader);
            for (const block of blocks.reverse()) {
                if (block.error) continue;
                const { ownedLines } = collectBlockRows(original, block);
                const ids = [...ownedLines].map(index => taskLinkId(original[index])).filter(id => id && updates.has(id)) as string[];
                if (!ids.length) continue;
                const header = block.hiddenConfig ? original[block.lineIndex] : original[block.lineIndex].split("{", 1)[0];
                const next = replaceDidaSyncBlockDeclaration(lines, block, header,
                    { ...block.config, excludedIds: [...new Set([...(block.config.excludedIds || []), ...ids])] });
                lines.splice(0, lines.length, ...next);
            }
        }
        return { changes, updated: lines.join(eol) };
    }

    private async writeReferences(updates: ReferenceUpdates, requireAll: boolean, onlyFile?: TFile) {
        const { vault } = this.plugin.app;
        const editorFor = (file: TFile) => this.plugin.taskNoteSyncManager.editorFor(file);
        let count = 0;
        let failure: Error | undefined;
        for (const file of onlyFile ? [onlyFile] : await this.links.find(new Set(updates.keys()))) {
            try {
                if (file.extension === "canvas") {
                    const changed = await updateCards(this.plugin.app, file,
                        text => this.transformReferences(text, file, updates, !!onlyFile).updated,
                        content => this.remember(file, content));
                    if (changed) {
                        // Live boards save asynchronously. Ignore our checkbox changes,
                        // but keep observing unrelated edits made before Canvas saves.
                        const snapshot = this.snapshots.get(file);
                        for (const [id, row] of snapshot || []) {
                            const status = updates.get(id);
                            if (typeof status === "number" && !this.pending.has(id)) {
                                row.checked = status === 2 ? row.rows.length : 0;
                            }
                        }
                        count++;
                    }
                    continue;
                }
                const source = editorFor(file);
                const content = source?.getValue() ?? await vault.cachedRead(file);
                if (!content.includes("obsidian://dida-task?")) continue;
                const { changes, updated } = this.transformReferences(content, file, updates, !!onlyFile);
                if (!changes.length) continue;
                const editor = editorFor(file);
                if (editor) {
                    if (editor.getValue() !== content) throw new Error("Editor changed during task update");
                    this.remember(file, updated);
                    if (onlyFile) editor.replaceRange(updated, editor.offsetToPos(0), editor.offsetToPos(content.length));
                    else editor.transaction({ changes });
                } else {
                    const saved = await vault.process(file, current => {
                        if (current !== content || editorFor(file)) return current;
                        this.remember(file, updated);
                        return updated;
                    });
                    if (saved !== updated) throw new Error("File changed during task update");
                }
                count += changes.length;
            } catch (error) {
                failure = new Error(`${file.path}: ${error instanceof Error ? error.message : error}`);
                console.warn("DidaSync: could not update task references", failure);
            }
        }
        // Queue batches are idempotent. Retry the batch; unchanged rows are skipped.
        if (requireAll && failure) throw failure;
        return count;
    }

    plugin: DidaSyncPlugin;
    taskRegex: RegExp;
    isOnline: boolean;

    constructor(plugin: DidaSyncPlugin) {
        this.plugin = plugin;
        this.links = new TaskLinkIndex(plugin.app, () => plugin.settings.taskNoteSyncTargetBlockHeader);
        this.taskRegex = /^(\s*)-\s*\[([ x])\]\s*(.+?)(\s*\[🔗Dida\]\(obsidian:\/\/dida-task\?didaId=([a-zA-Z0-9]+)\))?$/gm;
        this.isOnline = navigator.onLine;
        this.setupNetworkListeners();
    }

    setupNetworkListeners() {
        window.addEventListener("online", () => {
            this.isOnline = true;
        });
        window.addEventListener("offline", () => {
            this.isOnline = false;
        });
    }

    checkNetworkConnection(): boolean {
        return this.isOnline;
    }

    getNetworkStatus(): boolean {
        return this.isOnline;
    }

    detectNativeTasks(content: string, filePath: string): NativeTask[] {
        var tasks: NativeTask[] = [],
            lines = content.split(/\r?\n/);
        let inCodeBlock = false,
            codeBlockLang = "";
        let taskStack: Array<{ task: NativeTask; indentWidth: number; quotePrefix: string }> = [];
        
        for (let i = 0; i < lines.length; i++) {
            var line = lines[i],
                codeBlockMatch = line.match(/^\s*(?:>\s*)*(`{3,}|~{3,})/);
            
            if (codeBlockMatch) {
                taskStack = this.retainTaskScopeForContinuation(taskStack, line);
                if (inCodeBlock && codeBlockMatch[1].startsWith(codeBlockLang) && !line.slice(codeBlockMatch[0].length).trim()) {
                    inCodeBlock = false;
                    codeBlockLang = "";
                } else if (!inCodeBlock) {
                    inCodeBlock = true;
                    codeBlockLang = codeBlockMatch[1];
                }
            } else if (!inCodeBlock) {
                if (line.includes("`")) {
                    let inlineCodeMatch = line.match(/^(\s*)-\s*\[([ x])\]\s*(.+)$/);
                    if (inlineCodeMatch && inlineCodeMatch[3].match(/^`[^`]*`$/)) {
                        taskStack = this.retainTaskScopeForContinuation(taskStack, line);
                        continue;
                    }
                }
                
                const parsed = parseTaskLine(line);
                if (parsed) {
                    const taskDate = parsed.dueDate ? parsed.dueDate.match(/(\d{4}-\d{2}-\d{2})/)?.[1] || null : null;
                    if (parsed.title && parsed.title.length !== 0) {
                        var id = this.generateTaskId(filePath, i, parsed.title);
                        const indentWidth = this.getIndentWidth(parsed.indent);
                        const quoteDepth = (prefix: string) => (prefix.match(/>/g) || []).length;
                        const currentQuoteDepth = quoteDepth(parsed.quotePrefix);
                        while (taskStack.length > 0) {
                            const candidate = taskStack[taskStack.length - 1];
                            const candidateQuoteDepth = quoteDepth(candidate.quotePrefix);
                            if (candidateQuoteDepth > currentQuoteDepth
                                || (candidateQuoteDepth === currentQuoteDepth && candidate.indentWidth >= indentWidth)) {
                                taskStack.pop();
                                continue;
                            }
                            break;
                        }
                        const parentCandidate = taskStack[taskStack.length - 1];
                        const parentTask = parentCandidate && quoteDepth(parentCandidate.quotePrefix) === currentQuoteDepth
                            ? parentCandidate.task
                            : null;
                        const nativeTask: NativeTask = {
                            id: id,
                            title: parsed.title,
                            isCompleted: parsed.checkbox === "x",
                            didaId: parsed.didaId,
                            filePath: filePath,
                            lineNumber: i,
                            originalLine: line,
                            indent: parsed.indent,
                            parentLineNumber: parentTask?.lineNumber ?? null,
                            hasLink: !!parsed.didaId,
                            taskDate: taskDate,
                            startDate: parsed.startDate,
                            dueDate: parsed.dueDate,
                            isAllDay: parsed.isAllDay,
                            priority: parsed.priority,
                            repeatFlag: parsed.repeatFlag
                        };
                        tasks.push(nativeTask);
                        taskStack.push({ task: nativeTask, indentWidth, quotePrefix: parsed.quotePrefix });
                    } else if (line.trim().length > 0) {
                        taskStack = this.retainTaskScopeForContinuation(taskStack, line);
                    }
                } else if (line.trim().length > 0) {
                    taskStack = this.retainTaskScopeForContinuation(taskStack, line);
                }
            }
        }
        return tasks;
    }

    private retainTaskScopeForContinuation(
        taskStack: Array<{ task: NativeTask; indentWidth: number; quotePrefix: string }>,
        line: string
    ): Array<{ task: NativeTask; indentWidth: number; quotePrefix: string }> {
        const match = line.match(/^((?:(?:[ \t]*>[ \t]?))*)([ \t]*)/);
        if (!match) return [];

        const quoteDepth = (prefix: string) => (prefix.match(/>/g) || []).length;
        const currentQuoteDepth = quoteDepth(match[1] || "");
        const currentIndentWidth = this.getIndentWidth(match[2] || "");
        for (let index = taskStack.length - 1; index >= 0; index--) {
            const candidate = taskStack[index];
            if (quoteDepth(candidate.quotePrefix) !== currentQuoteDepth) continue;
            if (currentIndentWidth > candidate.indentWidth) return taskStack.slice(0, index + 1);
        }
        return [];
    }

    findParentTask(content: string, filePath: string, lineNumber: number): NativeTask | null {
        const tasks = this.detectNativeTasks(content, filePath);
        const task = tasks.find(candidate => candidate.lineNumber === lineNumber);
        if (!task || task.parentLineNumber === null) return null;
        return tasks.find(candidate => candidate.lineNumber === task.parentLineNumber) || null;
    }

    private getIndentWidth(indent: string): number {
        let width = 0;
        for (const character of indent) {
            width += character === "\t" ? 4 - (width % 4) : 1;
        }
        return width;
    }

    generateTaskId(filePath: string, lineNumber: number, title: string): string {
        return (filePath + `:${lineNumber}:` + title).replace(/[^a-zA-Z0-9]/g, "_");
    }
}
