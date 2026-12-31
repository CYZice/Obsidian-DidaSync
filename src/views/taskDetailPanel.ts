import { Notice, Platform } from "obsidian";
import type DidaSyncPlugin from "../main";
import type { DidaTask } from "../types";
import { createTaskDetailCheckbox, setIconElement, updateTaskCheckItemCount } from "../utils";
import { detailField } from "./taskDetailFields";

type ChecklistChange = { type: "edit"; index: number } | { type: "add" } | { type: "remove" };

interface TaskDetailPanelOptions {
    checkCount: HTMLButtonElement | null;
    showChecklist: boolean;
    focusTitle: boolean;
    saveDetails(title: string, content: string, field: "content" | "desc"): Promise<void>;
    saveChecklist(change: ChecklistChange): Promise<void>;
}

export function renderTaskDetailPanel(panel: HTMLElement, plugin: DidaSyncPlugin, task: DidaTask, options: TaskDetailPanelOptions) {
    const titleRow = panel.createDiv("dida-task-detail-header");
    const title = detailField(titleRow, task.title, plugin.t("taskView.detailTitlePlaceholder"), true);
    const section = panel.createDiv("dida-task-detail-check-items");
    const list = section.createDiv("dida-check-items-list");
    const add = section.createEl("button", { type: "button", cls: "dida-task-detail-add-check" });
    setIconElement(add, "plus");
    add.createSpan({ text: plugin.t("timeline.addCheckItem") });
    const renderCount = () => updateTaskCheckItemCount(options.checkCount, task.items);
    const reportError = (error: unknown) => { new Notice(String(error)); };
    const saveChecklist = (change: ChecklistChange) => {
        renderCount();
        void options.saveChecklist(change).catch(reportError);
    };
    const itemLabel = (value: string) => value || plugin.t("timeline.checkItemPlaceholder");

    const renderChecklist = () => {
        renderCount();
        list.empty();
        section.toggleClass("is-empty", !task.items?.length);
        task.items?.forEach((item, index) => {
            const row = list.createDiv("dida-check-item dida-task-detail-check-item");
            const checkbox = createTaskDetailCheckbox(row, item.status === 1, itemLabel(item.title));
            const input = row.createEl("input", {
                type: "text",
                value: item.title,
                cls: "dida-task-detail-check-input",
                placeholder: plugin.t("timeline.checkItemPlaceholder"),
                attr: { "aria-label": plugin.t("timeline.checkItemPlaceholder") }
            });
            input.toggleClass("dida-task-completed", checkbox.checked);
            const remove = row.createEl("button", { type: "button", cls: "dida-task-delete dida-task-detail-check-delete" });
            setIconElement(remove, "x");
            const updateLabels = () => {
                checkbox.setAttribute("aria-label", itemLabel(item.title));
                remove.setAttribute("aria-label", plugin.t("timeline.deleteCheckItem", { title: itemLabel(item.title) }));
            };
            updateLabels();
            checkbox.onchange = () => {
                item.status = checkbox.checked ? 1 : 0;
                item.completedTime = checkbox.checked ? new Date().toISOString() : null;
                input.toggleClass("dida-task-completed", checkbox.checked);
                saveChecklist({ type: "edit", index });
            };
            input.onchange = () => {
                item.title = input.value;
                updateLabels();
                saveChecklist({ type: "edit", index });
            };
            remove.onclick = event => {
                event.stopPropagation();
                task.items.splice(index, 1);
                saveChecklist({ type: "remove" });
                renderChecklist();
                const inputs = list.querySelectorAll<HTMLInputElement>(".dida-task-detail-check-input");
                (inputs[Math.min(index, inputs.length - 1)] || add).focus();
            };
        });
    };
    add.onclick = () => {
        const items = task.items ??= [];
        items.push({ id: Date.now().toString(), title: "", status: 0, sortOrder: items.length });
        saveChecklist({ type: "add" });
        renderChecklist();
        list.querySelector<HTMLInputElement>(".dida-task-detail-check-item:last-child .dida-task-detail-check-input")?.focus();
    };
    renderChecklist();

    const field = task.kind === "CHECKLIST" ? "desc" : "content";
    const contents = typeof task[field] === "string" ? task[field] : "";
    const notes = detailField(panel.createDiv("dida-task-detail-content"), contents, plugin.t("timeline.contentPlaceholder"));
    const footer = panel.createDiv("dida-task-detail-footer");
    let saved = { title: task.title, content: contents };
    let queued = saved;
    let pending = Promise.resolve();
    const flush = () => {
        const next = { title: title.value.trim() || queued.title, content: notes.value };
        if (!title.value.trim()) title.value = next.title;
        if (next.title === queued.title && next.content === queued.content) return pending;
        queued = next;
        const save = pending.then(async () => {
            try {
                await options.saveDetails(next.title, next.content, field);
                saved = next;
            } catch (error) {
                if (queued === next) queued = saved;
                reportError(error);
            }
        });
        pending = save;
        return save;
    };
    title.addEventListener("blur", () => { void flush(); });
    notes.addEventListener("blur", () => { void flush(); });
    title.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        title.blur();
    });
    notes.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing || (!event.ctrlKey && !event.metaKey)) return;
        event.preventDefault();
        notes.blur();
    });
    if (options.showChecklist && task.items?.length) {
        panel.ownerDocument.defaultView?.requestAnimationFrame(() => {
            if (panel.isConnected) section.scrollIntoView({ block: "nearest" });
        });
    } else if (options.focusTitle && !Platform.isMobile) {
        panel.ownerDocument.defaultView?.requestAnimationFrame(() => {
            if (!panel.isConnected) return;
            title.focus({ preventScroll: true });
            title.select();
        });
    }
    return { footer, flush };
}

export function renderTaskDetailReferences(footer: HTMLElement, plugin: DidaSyncPlugin, task: DidaTask, onOpen?: () => void) {
    const id = task.didaId;
    if (!id) return;
    const reportError = (error: unknown) => { new Notice(String(error)); };
    const noteOpened = () => { if (footer.isConnected) onOpen?.(); };
    void plugin.findFilesWithDidaId(id).then(files => {
        if (!footer.isConnected || !files.length) return;
        const actions = footer.createDiv("dida-task-detail-reference-actions");
        const label = files.length === 1 ? files[0].basename : plugin.t("taskView.linkedFiles", { count: files.length });
        const jump = actions.createEl("button", {
            type: "button",
            cls: "dida-task-jump-btn dida-task-detail-link-btn",
            attr: { "aria-label": plugin.t("taskActions.openNote"), title: label }
        });
        setIconElement(jump, "file-text");
        jump.createSpan({ text: label });
        jump.onclick = () => { void plugin.jumpToDidaIdInFile(id, jump, noteOpened).catch(reportError); };
        const references = actions.createEl("button", {
            type: "button",
            cls: "clickable-icon",
            attr: { "aria-label": plugin.t("taskActions.references") }
        });
        setIconElement(references, "link-2");
        references.onclick = () => { void plugin.showTaskReferences(id, references, noteOpened).catch(reportError); };
    }).catch(reportError);
}
