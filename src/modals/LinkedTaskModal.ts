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
    private flushText?: () => Promise<boolean>;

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
                    void plugin.jumpToDidaIdInFile(id, note, () => this.close())
                        .catch(error => new Notice(String(error)));
                };
            }).catch(console.warn);
        }
        const sidebar = header.createEl("button", {
            cls: "clickable-icon dida-linked-sidebar",
            attr: { "aria-label": plugin.t("linkedTask.sidebar") }
        });
        setIcon(sidebar, "panel-right-open");
        const body = task.kind === "CHECKLIST" ? "desc" : "content";
        const description = detailField(contentEl.createDiv("dida-task-detail-content"), task[body] || "",
            plugin.t("linkedTask.description"));
        let savedTitle = task.title;
        let savedDescription = task[body] || "";
        let pending = Promise.resolve(true);
        const save = (patch: Partial<DidaTask> = {}, projectId?: string) => {
            const nextTitle = title.value.trim();
            const nextDescription = description.value;
            const result = pending.then(async () => {
                const destination = projectId === (task.projectId || "inbox") ? undefined : projectId;
                if (nextTitle && nextTitle !== savedTitle) patch.title = nextTitle;
                if (nextDescription !== savedDescription) {
                    patch[body] = nextDescription;
                    if (task.items?.length) patch.content = patch.desc = nextDescription;
                }
                if (!Object.keys(patch).length && !destination) return true;
                try {
                    await plugin.saveLinkedTask(task, patch, destination);
                    if (patch.title !== undefined) savedTitle = patch.title;
                    if (patch[body] !== undefined) savedDescription = nextDescription;
                    return true;
                } catch (error) {
                    new Notice(error instanceof Error ? error.message : plugin.t("notice.syncFailed"));
                    return false;
                }
            });
            pending = result;
            return result;
        };
        this.flushText = async () => {
            const saved = await save();
            if (!title.value.trim()) title.value = savedTitle;
            return saved;
        };
        for (const input of [title, description]) {
            input.addEventListener("blur", () => { void this.flushText?.(); });
            input.addEventListener("keydown", event => {
                if (event.key !== "Enter" || event.isComposing || (input === description && !event.ctrlKey && !event.metaKey)) return;
                event.preventDefault();
                input.blur();
            });
        }
        const fields = contentEl.createDiv("dida-task-detail-footer");
        const project = fields.createEl("button", { cls: "dida-task-detail-project dida-clickable-project" });
        project.title = plugin.t("taskView.switchProject");
        setIcon(project.createSpan(), "folder");
        const name = project.createSpan();
        const priority = fields.createEl("button", { cls: "dida-task-detail-priority-btn" });
        setIcon(priority, "flag");
        const date = fields.createEl("button", { cls: "dida-task-detail-date dida-clickable-date" });
        renderDetailDate(plugin, date, task, task.status);
        date.onclick = async () => {
            await pending;
            if (!date.isConnected) return;
            this.picker = new DatePickerModal(this.app, null, async (start, isAllDay, end, repeatFlag): Promise<void | false> => {
                const schedule: TaskScheduleInput = {
                    startDate: start ? plugin.formatDidaDateTime(start) : null,
                    dueDate: start ? plugin.formatDidaDateTime(end || start) : null,
                    isAllDay, repeatFlag: repeatFlag || ""
                };
                const saved = await save(schedule);
                renderDetailDate(plugin, date, task, task.status);
                if (!saved) return false;
            }, date, plugin, null, {
                initialSchedule: task,
                scopeElement: this.containerEl,
                withOverlay: false
            });
            this.picker.open();
        };
        const levels = [
            [5, "taskView.priorityMenuHigh", "dida-priority-high"],
            [3, "taskView.priorityMenuMedium", "dida-priority-medium"],
            [1, "taskView.priorityMenuLow", "dida-priority-low"],
            [0, "taskView.priorityNone", ""]
        ] as const;
        const showPriority = () => {
            const rank = task.priority || 0;
            for (const [value, key, cls] of levels) {
                if (cls) priority.toggleClass(cls, value === rank);
                if (value === rank) priority.setAttribute("aria-label", plugin.t(key));
            }
        };
        showPriority();
        priority.onclick = () => this.menu.toggle(priority, menu => {
            for (const [value, key] of levels) {
                menu.addItem(item => item.setTitle(plugin.t(key)).setChecked(value === (task.priority || 0))
                    .onClick(async () => {
                        await save({ priority: value });
                        showPriority();
                    }));
            }
        });
        const original = task.projectId || "inbox";
        const options = new Map([[original, task.projectName || plugin.getProjectDisplayInfo(original).name]]);
        for (const entry of plugin.getAvailableProjectConfigs()) {
            if (!entry.isArchived && !entry.isLocalOnly && entry.id) options.set(entry.id, entry.name);
        }
        const showProject = () => name.setText(plugin.getProjectDisplayName(options.get(task.projectId || "inbox") || task.projectName));
        showProject();
        project.onclick = () => this.menu.toggle(project, menu => {
            for (const [id, label] of options) {
                menu.addItem(item => item.setTitle(plugin.getProjectDisplayName(label)).setChecked((task.projectId || "inbox") === id)
                    .onClick(async () => {
                        await save({}, id);
                        showProject();
                    }));
            }
        });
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
        sidebar.onclick = async () => {
            if (await this.flushText?.() && sidebar.isConnected) {
                this.close();
                plugin.openTaskDetails(task.didaId, undefined, "sidebar");
            }
        };
        const field = this.field;
        if (field) {
            // Anchor the picker after the first resize has positioned the dialog.
            requestAnimationFrame(() => requestAnimationFrame(() => {
                if (contentEl.isConnected) ({ date, priority, project })[field].click();
            }));
        }
    }

    onClose() {
        void this.flushText?.();
        this.flushText = undefined;
        this.resize?.disconnect();
        this.menu.close();
        this.picker?.close();
        this.contentEl.empty();
    }
}
