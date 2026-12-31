import type DidaSyncPlugin from "../main";
import type { TaskScheduleInput } from "../types";

export function detailField(parent: HTMLElement, value: string, placeholder: string, title = false) {
    const field = parent.createEl("textarea", {
        cls: title ? "dida-task-detail-title-input" : "dida-task-detail-textarea",
        attr: { "aria-label": placeholder, rows: 1 }
    });
    field.value = value || "";
    field.placeholder = placeholder;
    if (title) field.spellcheck = false;
    const win = field.ownerDocument.defaultView;
    const inline = !!field.closest(".dida-task-details");
    if (inline && CSS.supports("field-sizing", "content")) {
        field.style.setProperty("field-sizing", "content");
        return field;
    }
    const grow = () => {
        field.style.height = "auto";
        field.style.height = field.scrollHeight + "px";
    };
    field.addEventListener("input", grow);
    win?.requestAnimationFrame(grow);
    if (inline) {
        let width = 0;
        const observer = new ResizeObserver(([entry]) => {
            if (!field.isConnected) {
                observer.disconnect();
            } else if (entry.contentRect.width !== width) {
                width = entry.contentRect.width;
                grow();
            }
        });
        observer.observe(parent);
    }
    return field;
}

export function taskDayLabel(plugin: DidaSyncPlugin, value: string | null | undefined): string {
    if (!value) return "";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return "";
    const target = new Date(parsed);
    target.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diffDays = Math.round((target.getTime() - today.getTime()) / 86400000);
    if (diffDays === 0) return plugin.t("taskView.dueToday");
    if (diffDays === 1) return plugin.t("taskView.dueTomorrow");
    if (diffDays === -1) return plugin.t("taskView.dueYesterday");
    return `${target.getMonth() + 1}/${target.getDate()}`;
}

export function renderDetailDate(plugin: DidaSyncPlugin, chip: HTMLElement, schedule: Partial<TaskScheduleInput>, status: number) {
    const value = schedule.dueDate || schedule.startDate;
    const label = taskDayLabel(plugin, value);
    chip.classList.remove("is-empty", "today", "overdue");
    if (!value || !label) {
        chip.setText(plugin.t("taskView.setDate"));
        chip.addClass("is-empty");
        return;
    }
    const due = new Date(value);
    const time = String(due.getHours()).padStart(2, "0") + ":" + String(due.getMinutes()).padStart(2, "0");
    chip.setText(label + (schedule.isAllDay ? " · " + plugin.t("schedule.allDay") : " " + time));
    const day = due.setHours(0, 0, 0, 0);
    const today = new Date().setHours(0, 0, 0, 0);
    if (day === today) chip.addClass("today");
    else if (day < today && status !== 2) chip.addClass("overdue");
}
