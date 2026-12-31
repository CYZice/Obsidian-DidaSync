import { Modal, Notice, setIcon } from "obsidian";
import type DidaSyncPlugin from "../main";
import type { DidaTask, TaskScheduleInput } from "../types";
import { DatePickerModal } from "./DatePickerModal";

import { TaskDetailMenu } from "../TaskDetailMenu";
import { detailField, renderDetailDate } from "../views/taskDetailFields";

export type LinkedField = "date" | "priority" | "project";

export class LinkedTaskModal extends Modal {
    private menu = new TaskDetailMenu();
    private resize?: ResizeObserver;
    private picker?: DatePickerModal;

    constructor(private plugin: DidaSyncPlugin, private task: DidaTask, private anchor?: DOMRect, private field?: LinkedField) {
        super(plugin.app);
    }

    onOpen() {
        const { plugin, task, contentEl } = this;
        this.modalEl.addClass("dida-linked-task");
        this.modalEl.setAttribute("aria-label", plugin.t("linkedTask.edit"));
        this.containerEl.addClass("dida-linked-container");
        this.scope.register([], "Escape", () => {
            if (!this.picker?.popup.container) return;
            this.picker.close();
            return false;
        });
        const header = contentEl.createDiv("dida-task-detail-header");
        const title = detailField(header, task.title,
            plugin.t("taskView.detailTitlePlaceholder"), true);
        if (task.didaId) {
            const id = task.didaId;
            void plugin.findFilesWithDidaId(id).then(files => {
                if (!files.length || !header.isConnected) return;
                const note = header.createEl("button", {
                    cls: "clickable-icon",
                    attr: { "aria-label": plugin.t("taskActions.openNote") }
                });
                setIcon(note, "file-text");
                note.onclick = () => {
                    this.close();
                    void plugin.jumpToDidaIdInFile(id);
                };
            }).catch(console.warn);
        }
        const sidebar = header.createEl("button", {
            cls: "clickable-icon dida-linked-sidebar",
            attr: { "aria-label": plugin.t("linkedTask.sidebar") }
        });
        setIcon(sidebar, "panel-right-open");
        const body = task.kind === "CHECKLIST" ? "desc" : "content";
        const originalDescription = task[body] || "";
        const description = detailField(contentEl.createDiv("dida-task-detail-content"), originalDescription,
            plugin.t("linkedTask.description"));
        const fields = contentEl.createDiv("dida-task-detail-footer");
        const project = fields.createEl("button", { cls: "dida-task-detail-project dida-clickable-project" });
        project.title = plugin.t("taskView.switchProject");
        setIcon(project.createSpan(), "folder");
        const name = project.createSpan();
        const priority = fields.createEl("button", { cls: "dida-task-detail-priority-btn" });
        setIcon(priority, "flag");
        const date = fields.createEl("button", { cls: "dida-task-detail-date dida-clickable-date" });
        let schedule: TaskScheduleInput | undefined;
        renderDetailDate(plugin, date, task, task.status);
        date.onclick = () => {
            this.picker = new DatePickerModal(this.app, null, (start, isAllDay, end, repeatFlag) => {
                schedule = {
                    startDate: start ? plugin.formatDidaDateTime(start) : null,
                    dueDate: start ? plugin.formatDidaDateTime(end || start) : null,
                    isAllDay, repeatFlag: repeatFlag || ""
                };
                renderDetailDate(plugin, date, schedule, task.status);
            }, date, plugin, null, {
                initialSchedule: schedule || task,
                scopeElement: this.containerEl,
                popupClass: "dida-linked-date-popup",
                withOverlay: false
            });
            this.picker.open();
        };
        let rank = task.priority || 0;
        const levels = [
            [5, "taskView.priorityMenuHigh", "dida-priority-high"],
            [3, "taskView.priorityMenuMedium", "dida-priority-medium"],
            [1, "taskView.priorityMenuLow", "dida-priority-low"],
            [0, "taskView.priorityNone", ""]
        ] as const;
        const showPriority = () => {
            for (const [value, key, cls] of levels) {
                if (cls) priority.toggleClass(cls, value === rank);
                if (value === rank) priority.setAttribute("aria-label", plugin.t(key));
            }
        };
        showPriority();
        priority.onclick = () => this.menu.toggle(priority, menu => {
            for (const [value, key] of levels) {
                menu.addItem(item => item.setTitle(plugin.t(key)).setChecked(value === rank)
                    .onClick(() => { rank = value; showPriority(); }));
            }
        });
        const original = task.projectId || "inbox";
        const options = new Map([[original, task.projectName || plugin.getProjectDisplayInfo(original).name]]);
        for (const entry of plugin.getAvailableProjectConfigs()) {
            if (!entry.isArchived && !entry.isLocalOnly && entry.id) options.set(entry.id, entry.name);
        }
        let selected = original;
        const showProject = () => name.setText(plugin.getProjectDisplayName(options.get(selected)!));
        showProject();
        project.onclick = () => this.menu.toggle(project, menu => {
            for (const [id, label] of options) {
                menu.addItem(item => item.setTitle(plugin.getProjectDisplayName(label)).setChecked(selected === id)
                    .onClick(() => { selected = id; showProject(); }));
            }
        });
        const save = fields.createEl("button", { cls: "mod-cta", text: plugin.t("common.save") });
        const anchor = this.anchor;
        if (anchor) {
            const modal = this.modalEl;
            this.resize = new ResizeObserver(() => {
                const { innerWidth, innerHeight } = modal.ownerDocument.defaultView!;
                const top = anchor.bottom + 8;
                const y = top + modal.offsetHeight < innerHeight - 10 ? top : anchor.top - modal.offsetHeight - 8;
                modal.style.left = Math.max(10, Math.min(anchor.left - 16, innerWidth - modal.offsetWidth - 10)) + "px";
                modal.style.top = Math.max(10, Math.min(y, innerHeight - modal.offsetHeight - 10)) + "px";
            });
            modal.addClass("is-anchored");
            this.resize.observe(modal);
        }
        const finish = async (showSidebar: boolean) => {
            if (!title.value.trim()) {
                title.focus();
                new Notice(plugin.t("notice.taskTitleEmpty"));
                return;
            }
            save.disabled = sidebar.disabled = true;
            try {
                const patch: Partial<DidaTask> = { ...schedule };
                if (title.value.trim() !== task.title) patch.title = title.value.trim();
                if (rank !== (task.priority || 0)) patch.priority = rank;
                if (description.value !== originalDescription) {
                    patch[body] = description.value;
                    if (task.items?.length) patch.content = patch.desc = description.value;
                }
                if (Object.keys(patch).length || selected !== original) {
                    await plugin.saveLinkedTask(task, patch, selected !== original ? selected : undefined);
                }
                this.close();
                if (showSidebar) plugin.openTaskDetails(task.didaId, undefined, "sidebar");
            } catch (error) {
                save.disabled = sidebar.disabled = false;
                new Notice(error instanceof Error ? error.message : plugin.t("notice.syncFailed"));
            }
        };
        save.onclick = () => finish(false);
        sidebar.onclick = () => finish(true);
        const field = this.field;
        if (field) {
            // Anchor the picker after the first resize has positioned the dialog.
            requestAnimationFrame(() => requestAnimationFrame(() => {
                if (contentEl.isConnected) ({ date, priority, project })[field].click();
            }));
        }
    }

    onClose() {
        this.resize?.disconnect();
        this.menu.close();
        this.picker?.close();
        this.contentEl.empty();
    }
}
