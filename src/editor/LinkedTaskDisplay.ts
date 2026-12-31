import { syntaxTree } from "@codemirror/language";
import { Prec, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { editorLivePreviewField, MarkdownPostProcessorContext, Platform, setIcon } from "obsidian";
import type DidaSyncPlugin from "../main";
import type { LinkedField } from "../modals/LinkedTaskModal";
import { DIDA_LINK_RE, tasksRepeatToRRule } from "../taskLineFormat";
import { translateRepeatFlag } from "../utils";

// Consume only the generated suffix. Leave the checkbox, title and user text to Obsidian.
const tokenPattern = /[ \t]+(?:\[(\d{1,2}:\d\d\s*-\s*\d{1,2}:\d\d)\]|(🛫|📅)\s*(\d{4}-\d\d-\d\d)|(🔴|🟡|🔵|⚪)|🔁\s*(every (?:\d+ )?[a-zA-Z]+(?: on (?:the \d+(?:st|nd|rd|th)|[a-zA-Z]+))?)|\^\[([^\]]+)\])(?=\s|$)/uy;

function suffixTokens(text: string) {
    const tokens: RegExpExecArray[] = [];
    let length = 0;
    while (length < text.length) {
        tokenPattern.lastIndex = length;
        const token = tokenPattern.exec(text);
        if (!token) break;
        tokens.push(token);
        length = tokenPattern.lastIndex;
    }
    return { tokens, length };
}

function addChip(group: HTMLElement, plugin: DidaSyncPlugin, icon: string, label: string, field?: LinkedField, text?: string) {
    const button = group.createEl("button", { attr: { type: "button", "aria-label": label } });
    const symbol = button.createSpan();
    setIcon(symbol, icon);
    if (text) button.createSpan({ text });
    button.onmousedown = event => event.preventDefault();
    button.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        plugin.openTaskDetails(group.dataset.didaId!, button.getBoundingClientRect(), event.ctrlKey || event.metaKey ? "sidebar" : field);
    };
    return symbol;
}

function render(plugin: DidaSyncPlugin, id: string, tokens: RegExpExecArray[], doc: Document) {
    const group = doc.createElement("span");
    group.className = "dida-inline-task";
    group.dataset.didaId = id;
    const chip = (icon: string, label: string, field?: LinkedField, text?: string) =>
        addChip(group, plugin, icon, label, field, text);
    const linkLabel = Platform.isMobile ? plugin.t("linkedTask.edit") :
        plugin.t("linkedTask.shortcut", { key: Platform.isMacOS ? "Cmd" : "Ctrl" });
    chip("link", linkLabel);
    for (const [, time, dateIcon, date, priority, repeat, project] of tokens) {
        if (time) chip("clock", time, "date", time.replace(/\s*-\s*/, "–"));
        if (date) chip(dateIcon === "🛫" ? "calendar-arrow-up" : "calendar", date, "date", date);
        if (priority) {
            const [level, key] = priority === "🔴" ? ["high", "taskView.priorityHigh"] as const
                : priority === "🟡" ? ["medium", "taskView.priorityMedium"] as const
                : priority === "🔵" ? ["low", "taskView.priorityLow"] as const
                : ["none", "taskView.priorityNone"] as const;
            chip("flag", plugin.t(key), "priority").addClass("dida-priority-menu-icon-" + level);
        }
        if (repeat) {
            const rule = tasksRepeatToRRule(repeat);
            const label = rule && translateRepeatFlag(rule, plugin.getUiLanguage())?.label;
            chip("repeat", repeat, "date", label || repeat);
        }
        if (project) chip("folder", project, "project", project);
    }
    return group;
}

class LinkedWidget extends WidgetType {
    constructor(private plugin: DidaSyncPlugin, private id: string, private suffix: string, private tokens: RegExpExecArray[]) { super(); }
    eq(other: LinkedWidget) { return this.id === other.id && this.suffix === other.suffix; }
    toDOM(view: EditorView) {
        return render(this.plugin, this.id, this.tokens, view.dom.ownerDocument);
    }
}

function decorations(view: EditorView, plugin: DidaSyncPlugin) {
    const builder = new RangeSetBuilder<Decoration>();
    const { state } = view;
    if (!state.field(editorLivePreviewField, false)) return builder.finish();
    let last = -1;
    for (const range of view.visibleRanges) {
        for (let pos = range.from; pos <= range.to;) {
            const line = state.doc.lineAt(pos);
            pos = line.to + 1;
            if (line.from === last || !line.text.includes("obsidian://dida-task")) continue;
            last = line.from;
            if (!/^(?:\s*>\s*)*\s*[-+*]\s+\[[ xX]\]\s/.test(line.text)) continue;
            const match = DIDA_LINK_RE.exec(line.text);
            if (!match) continue;
            const from = line.from + match.index;
            if (/code|frontmatter/i.test(syntaxTree(state).resolveInner(from, 1).name)) continue;
            const rest = line.text.slice(match.index + match[0].length);
            const { length, tokens } = suffixTokens(rest);
            const to = from + match[0].length + length;
            if (state.selection.ranges.some(r => r.from <= to && r.to >= from)) continue;
            builder.add(from, to, Decoration.replace({
                widget: new LinkedWidget(plugin, match[1], rest.slice(0, length), tokens)
            }));
        }
    }
    return builder.finish();
}

export function linkedTaskDisplay(plugin: DidaSyncPlugin) {
    return Prec.highest(ViewPlugin.define(view => ({
        decorations: decorations(view, plugin),
        update(update) {
            if (update.docChanged || update.viewportChanged || update.selectionSet ||
                update.startState.field(editorLivePreviewField, false) !== update.state.field(editorLivePreviewField, false)) {
                this.decorations = decorations(update.view, plugin);
            }
        }
    }), { decorations: value => value.decorations }));
}

export function renderLinkedTasks(container: HTMLElement, plugin: DidaSyncPlugin, context?: MarkdownPostProcessorContext) {
    let projects: Map<string, string[]> | undefined;
    const projectFromSource = (id: string) => {
        if (!projects) {
            projects = new Map();
            const section = context?.getSectionInfo(container);
            for (const line of section?.text.split("\n").slice(section.lineStart, section.lineEnd + 1) ?? []) {
                const link = DIDA_LINK_RE.exec(line);
                if (!link) continue;
                const label = suffixTokens(line.slice(link.index + link[0].length)).tokens.find(token => token[7])?.[7];
                if (!label) continue;
                const labels = projects.get(link[1]) || [];
                labels.push(label);
                projects.set(link[1], labels);
            }
        }
        return projects.get(id)?.shift();
    };
    container.querySelectorAll<HTMLAnchorElement>('li.task-list-item a[href^="obsidian://dida-task?didaId="]').forEach(link => {
        const id = new URL(link.href).searchParams.get("didaId");
        if (!id || !link.textContent?.includes("Dida")) return;
        const next = link.nextSibling;
        const suffix = next?.nodeType === Node.TEXT_NODE ? next as Text : null;
        const { tokens, length } = suffixTokens(suffix?.data || "");
        const group = render(plugin, id, tokens, link.ownerDocument);
        suffix?.deleteData(0, length);
        link.replaceWith(group);
        // Reading view parses ^[List] as an inline footnote, rendered in a later section.
        const ref = suffix?.nextSibling;
        if (!suffix?.data.trim() && ref instanceof HTMLElement && ref.matches("sup.footnote-ref")) {
            const foot = ref.querySelector<HTMLAnchorElement>("a[data-footref^='[inline']");
            if (foot) {
                group.dataset.projectRef = foot.hash.slice(1);
                const project = projectFromSource(id);
                if (project) {
                    addChip(group, plugin, "folder", project, "project", project);
                    group.dataset.projectRendered = "true";
                    ref.classList.add("dida-inline-footnote");
                }
            }
        }
    });
    const anchor = container.matches(".footnotes") ? container
        : container.querySelector<HTMLElement>(".footnotes, .dida-inline-task[data-project-ref]");
    if (!anchor) return;
    // Sections and footnotes can be attached separately by the reading renderer.
    const resolve = () => anchor.ownerDocument.defaultView?.requestAnimationFrame(() => {
        if (anchor.isConnected) resolveProjectFootnotes(anchor, plugin);
    });
    if (anchor.isConnected) resolve();
    else anchor.onNodeInserted(resolve, true);
}

function resolveProjectFootnotes(container: HTMLElement, plugin: DidaSyncPlugin) {
    const root = container.closest(".markdown-preview-view")
        ?? container.closest(".cm-callout, .markdown-rendered") ?? container;
    const notes = root.querySelectorAll<HTMLElement>(".footnotes li[id]");
    if (!notes.length) return;
    const groups = new Map<string, HTMLElement[]>();
    root.querySelectorAll<HTMLElement>(".dida-inline-task[data-project-ref]").forEach(group => {
        const ref = group.dataset.projectRef!;
        const matches = groups.get(ref) || [];
        matches.push(group);
        groups.set(ref, matches);
    });
    if (!groups.size) return;
    notes.forEach((note, index) => {
        const matches = groups.get(note.id);
        if (matches) matches.forEach(group => renderProject(group, note, plugin));
        // Obsidian numbers references before we hide generated footnotes.
        else if (!note.classList.contains("dida-inline-footnote")) note.setAttribute("value", String(index + 1));
    });
}

function renderProject(group: HTMLElement, note: HTMLElement, plugin: DidaSyncPlugin) {
    const label = note.textContent?.replace(/↩︎?\s*$/, "").trim();
    if (!label) return;
    if (!group.dataset.projectRendered) addChip(group, plugin, "folder", label, "project", label);
    group.nextElementSibling?.classList.add("dida-inline-footnote");
    note.classList.add("dida-inline-footnote");
    delete group.dataset.projectRef;
}
