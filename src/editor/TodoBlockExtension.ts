import { renderLinkedTasks } from "./LinkedTaskDisplay";
import { Prec, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { Notice, editorInfoField, MarkdownPostProcessorContext, setIcon, TFile } from "obsidian";
import type DidaSyncPlugin from "../main";
import { TaskNoteSyncModal } from "../modals/TaskNoteSyncModal";
import { collectBlockRows, generatedMarker, parseDidaSyncBlocks, quoteManagedLine, taskLinkId } from "../taskNoteBlock";

class BlockActions extends WidgetType {
    constructor(private plugin: DidaSyncPlugin, private file: TFile, private line: number, private progress: string) {
        super();
    }

    eq(other: BlockActions) {
        return this.file === other.file && this.line === other.line && this.progress === other.progress;
    }

    toDOM() {
        const actions = createSpan({ cls: "dida-todo-actions" });
        const button = (icon: string, label: string, run: (trigger: HTMLElement) => void) => {
            const el = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label, type: "button" } });
            setIcon(el, icon);
            el.onmousedown = event => {
                event.preventDefault();
                event.stopPropagation();
            };
            el.onclick = event => {
                event.stopPropagation();
                run(el);
            };
        };
        if (this.progress) actions.createSpan({ cls: "dida-todo-progress", text: this.progress,
            attr: { title: this.plugin.t("taskActions.progress") } });
        actions.dataset.progress = this.progress;
        button("plus", this.plugin.t("modal.addTask.title"), trigger =>
            void this.plugin.taskNoteSyncManager.quickCreate(this.file, this.line, trigger)
                .catch(error => new Notice(String(error))));
        button("refresh-cw", this.plugin.t("taskNote.refresh"), () =>
            void this.plugin.taskNoteSyncManager.syncDidaBlocksInFile(this.file, this.line));
        button("settings", this.plugin.t("taskNote.edit"), () =>
            new TaskNoteSyncModal(this.plugin.app, this.plugin, this.file, { mode: "blocks", editLine: this.line }).open());
        return actions;
    }
}

function blockProgress(lines: string[], block: ReturnType<typeof parseDidaSyncBlocks>[number]) {
    const rows = lines.slice(block.insertIndex, block.endIndex).filter(row =>
        /^\s*(?:>\s*)?- \[[ xX]\] /.test(row) && !/^\s*(?:>\s*)?- \[ \] (No pending tasks|无待办任务)\s*$/.test(row));
    return rows.length ? rows.filter(row => /^\s*(?:>\s*)?- \[[xX]\] /.test(row)).length + "/" + rows.length : "";
}

export function addTodoPreviewActions(plugin: DidaSyncPlugin, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
    renderLinkedTasks(el, plugin, ctx);
    const title = el.querySelector(".callout-title");
    if (!title || title.querySelector(".dida-todo-actions")) return;
    const info = ctx.getSectionInfo(el);
    const file = plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!info || !(file instanceof TFile)) return;
    const lines = info.text.split("\n");
    const block = parseDidaSyncBlocks(lines, plugin.settings.taskNoteSyncTargetBlockHeader)
        .find(item => item.lineIndex === info.lineStart && item.isCallout);
    if (block) {
        title.appendChild(new BlockActions(plugin, file, block.lineIndex, blockProgress(lines, block)).toDOM());
    }
}

function blockHeaders(view: EditorView, plugin: DidaSyncPlugin) {
    const text = view.state.doc.toString();
    if (!text.includes("didasync") && !text.includes("range")) return [];
    return parseDidaSyncBlocks(text.split("\n"), plugin.settings.taskNoteSyncTargetBlockHeader);
}

type Headers = ReturnType<typeof blockHeaders>;

function decorations(view: EditorView, plugin: DidaSyncPlugin, blocks: Headers) {
    const builder = new RangeSetBuilder<Decoration>();
    const file = view.state.field(editorInfoField, false)?.file;
    if (!file) return builder.finish();
    const doc = view.state.doc;
    const lines = doc.toString().split("\n");
    for (const block of blocks) {
        const pos = doc.line(block.lineIndex + 1).to;
        builder.add(pos, pos, Decoration.widget({
            widget: new BlockActions(plugin, file, block.lineIndex, blockProgress(lines, block)), side: 1
        }));
    }
    return builder.finish();
}

// Live Preview replaces the whole callout, including CodeMirror line widgets.
function addLiveActions(view: EditorView, plugin: DidaSyncPlugin, blocks: Headers) {
    const file = view.state.field(editorInfoField, false)?.file;
    if (!file) return;
    const titles = view.contentDOM.querySelectorAll<HTMLElement>(".cm-callout .callout-title");
    if (!titles.length) return;
    const doc = view.state.doc;
    const lines = doc.toString().split("\n");
    titles.forEach(title => {
        const line = doc.lineAt(view.posAtDOM(title.closest(".cm-callout")!)).number - 1;
        const existing = title.querySelector<HTMLElement>(".dida-todo-actions");
        const managed = blocks.find(b => b.lineIndex === line && b.isCallout);
        const progress = managed ? blockProgress(lines, managed) : "";
        renderLinkedTasks(title.parentElement!, plugin);
        if (managed && existing?.dataset.line === String(line) && existing.dataset.progress === progress) return;
        existing?.remove();
        if (!managed) return;
        const actions = new BlockActions(plugin, file, line, progress).toDOM();
        actions.dataset.line = String(line);
        title.appendChild(actions);
    });
}

const dragging = new WeakSet<EditorView>();

function dropTasks(event: DragEvent, view: EditorView, plugin: DidaSyncPlugin) {
    const payload = event.dataTransfer?.getData("text/plain").replace(/\r\n/g, "\n").replace(/\n$/, "");
    if (!payload) return false;
    const rows = payload.split("\n");
    if (!rows.every(row => /^(?:> ?)?\s*-\s*\[[ xX]\]\s+/.test(row))) return false;
    const callout = (event.target as HTMLElement).closest(".cm-callout");
    const pos = callout ? view.posAtDOM(callout) : view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return false;
    const { doc, selection } = view.state;
    const target = doc.lineAt(pos).number - 1;
    const lines = doc.toString().split("\n");
    const block = parseDidaSyncBlocks(lines, plugin.settings.taskNoteSyncTargetBlockHeader)
        .find(b => target >= b.lineIndex && target < b.endIndex);
    if (!block || block.error) return false;
    event.preventDefault();
    const end = block.endIndex;
    const from = selection.main.from;
    const to = selection.main.to;
    const source = doc.lineAt(from);
    const internal = dragging.has(view) && !event.ctrlKey && !event.altKey &&
        source.from === from && doc.sliceString(from, to).replace(/\n$/, "") === payload &&
        (doc.lineAt(to).to === to || doc.lineAt(to).from === to);
    const { manualIds: ids, owned, ownedLines } = collectBlockRows(lines, block);
    const add = rows.filter(row => {
        const id = taskLinkId(row);
        if (id && ids.has(id)) return false;
        if (id) ids.add(id);
        return true;
    }).map(row => quoteManagedLine(row.replace(/^> ?/, ""), block.isCallout));
    if (!add.length || (internal && add.length !== rows.length)) return true;
    const changes = [];
    if (internal) {
        const last = source.number + rows.length - 1;
        if (last > block.lineIndex && source.number <= end) return true;
        changes.push({ from, to: Math.min(doc.length, doc.line(last).to + 1), insert: "" });
    }
    // Pin matching generated tasks in the same undo step, without a network query.
    const pinned = new Set(add.map(taskLinkId).filter(id => id && owned.has(id)));
    for (const i of ownedLines) {
        if (!pinned.has(taskLinkId(lines[i]))) continue;
        const line = doc.line(i + 1);
        const heading = lines[i - 1];
        const removeHeading = /^(?:> )?### \d{4}-\d{2}-\d{2}$/.test(heading)
            && !ownedLines.has(i + 1);
        changes.push({ from: removeHeading ? doc.line(i).from : line.from, to: line.to + 1, insert: "" });
    }
    if (pinned.size) {
        const marker = doc.line(block.startMarkerIndex + 2);
        if (marker.text.includes("<!-- didasync:generated ")) {
            const remaining = [...owned].filter(id => !pinned.has(id));
            changes.push({ from: marker.from, to: marker.to, insert: generatedMarker(remaining, block.isCallout) });
        }
    }
    const at = doc.line(end).to;
    changes.push({ from: at, insert: "\n" + add.join("\n") });
    view.dispatch({ changes, userEvent: "input.drop" });
    return true;
}

export function createTodoBlockExtension(plugin: DidaSyncPlugin) {
    return [
        Prec.highest(EditorView.domEventHandlers({
            dragstart: (_, view) => { dragging.add(view); },
            dragend: (_, view) => { dragging.delete(view); },
            drop: (event, view) => {
                try { return dropTasks(event, view, plugin); }
                finally { dragging.delete(view); }
            }
        })),
        ViewPlugin.define(view => {
            // Obsidian swallows editor events inside rendered callout widgets.
            const onDrag = (event: DragEvent) => {
                const target = event.target as HTMLElement;
                if (!target.closest(".cm-callout")?.querySelector(".dida-todo-actions")) return;
                if (event.type === "dragover") {
                    if (event.dataTransfer?.types.includes("text/plain")) event.preventDefault();
                } else if (dropTasks(event, view, plugin)) {
                    event.stopPropagation();
                    dragging.delete(view);
                }
            };
            view.dom.addEventListener("dragover", onDrag, true);
            view.dom.addEventListener("drop", onDrag, true);
            let blocks = blockHeaders(view, plugin);
            const render = () => addLiveActions(view, plugin, blocks);
            const observer = new MutationObserver(render);
            const initial = window.requestAnimationFrame(render);
            observer.observe(view.contentDOM, { childList: true, subtree: true });
            return {
                decorations: decorations(view, plugin, blocks),
                update(update: ViewUpdate) {
                    if (!update.docChanged) return;
                    blocks = blockHeaders(update.view, plugin);
                    this.decorations = decorations(update.view, plugin, blocks);
                },
                destroy() {
                    window.cancelAnimationFrame(initial);
                    observer.disconnect();
                    view.dom.removeEventListener("dragover", onDrag, true);
                    view.dom.removeEventListener("drop", onDrag, true);
                    view.contentDOM.querySelectorAll(".cm-callout .dida-todo-actions").forEach(el => el.remove());
                }
            };
        }, { decorations: value => value.decorations })
    ];
}
