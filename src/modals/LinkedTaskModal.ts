import { Modal, Notice, setIcon } from "obsidian";
import type DidaSyncPlugin from "../main";
import type { DidaTask, TaskScheduleInput } from "../types";
import { DatePickerModal } from "./DatePickerModal";

export class LinkedTaskModal extends Modal {
    private picker?: DatePickerModal;

    constructor(private plugin: DidaSyncPlugin, private task: DidaTask) {
        super(plugin.app);
    }

    onOpen() {
        const { plugin, task, contentEl } = this;
        this.modalEl.addClass("dida-linked-task");
        this.setTitle(plugin.t("linkedTask.edit"));
        const title = contentEl.createEl("input", { type: "text", value: task.title,
            attr: { "aria-label": plugin.t("taskView.detailTitlePlaceholder") } });
        const description = contentEl.createEl("textarea", {
            attr: { rows: 4, placeholder: plugin.t("linkedTask.description"), "aria-label": plugin.t("linkedTask.description") } });
        const originalDescription = task.content || task.desc || "";
        description.value = originalDescription;
        const fields = contentEl.createDiv("dida-linked-fields");
        const date = fields.createEl("button");
        setIcon(date.createSpan(), "calendar-days");
        const label = date.createSpan();
        let schedule: TaskScheduleInput | undefined;
        const renderDate = (value: Partial<TaskScheduleInput>) => {
            const day = value.dueDate || value.startDate;
            label.setText(day ? new Date(day).toLocaleString(plugin.getUiLanguage(), {
                year: "numeric", month: "short", day: "numeric",
                ...(!value.isAllDay && { hour: "2-digit", minute: "2-digit" })
            }) : plugin.t("taskView.setDate"));
        };
        renderDate(task);
        date.onclick = () => {
            this.picker = new DatePickerModal(this.app, null, (start, isAllDay, end, repeatFlag) => {
                schedule = {
                    startDate: start ? plugin.formatDidaDateTime(start) : null,
                    dueDate: start ? plugin.formatDidaDateTime(end || start) : null,
                    isAllDay, repeatFlag: repeatFlag || ""
                };
                renderDate(schedule);
            }, date, plugin, null, { initialSchedule: schedule || task });
            this.picker.open();
        };
        const priority = fields.createEl("select", { attr: { "aria-label": plugin.t("taskView.priorityLabel") } });
        for (const [value, key] of [[0, "taskView.priorityNone"], [5, "taskView.priorityMenuHigh"],
            [3, "taskView.priorityMenuMedium"], [1, "taskView.priorityMenuLow"]] as const) {
            priority.createEl("option", { value: String(value), text: plugin.t(key) });
        }
        priority.value = String(task.priority || 0);
        const project = fields.createEl("select", { attr: { "aria-label": plugin.t("modal.addTask.project") } });
        const original = task.projectId || "inbox";
        const options = new Map([[original, task.projectName || plugin.getProjectDisplayInfo(original).name]]);
        for (const entry of plugin.getAvailableProjectConfigs()) {
            if (!entry.isArchived && !entry.isLocalOnly && entry.id) options.set(entry.id, entry.name);
        }
        for (const [value, name] of options) project.createEl("option", { value, text: plugin.getProjectDisplayName(name) });
        const actions = contentEl.createDiv("modal-button-container");
        actions.createEl("button", { text: plugin.t("common.cancel") }).onclick = () => this.close();
        const save = actions.createEl("button", { cls: "mod-cta", text: plugin.t("common.save") });
        save.onclick = async () => {
            if (!title.value.trim()) {
                title.focus();
                new Notice(plugin.t("notice.taskTitleEmpty"));
                return;
            }
            save.disabled = true;
            try {
                const patch: Partial<DidaTask> = { ...schedule };
                if (title.value.trim() !== task.title) patch.title = title.value.trim();
                if (Number(priority.value) !== (task.priority || 0)) patch.priority = Number(priority.value);
                if (description.value !== originalDescription) patch.content = patch.desc = description.value;
                await plugin.saveLinkedTask(task, patch, project.value !== original ? project.value : undefined);
                this.close();
            } catch (error) {
                save.disabled = false;
                new Notice(error instanceof Error ? error.message : plugin.t("notice.syncFailed"));
            }
        };
    }

    onClose() {
        this.picker?.close();
        this.contentEl.empty();
    }
}
