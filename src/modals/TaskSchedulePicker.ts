import { App } from "obsidian";
import DidaSyncPlugin from "../main";
import { setIconElement } from "../utils";
import { formatWeekdayNarrow, formatYearMonth, MessageKey, MessageParams, ResolvedLanguage, translateDefault, weekdayDate } from "../i18n";
import {
    clearTaskSchedule,
    createTaskScheduleState,
    setTaskScheduleEndMinutes,
    setTaskScheduleStartMinutes,
    TASK_SCHEDULE_STEP_MINUTES,
    TaskScheduleState,
    TaskScheduleStateOptions,
    TaskScheduleValue,
    taskScheduleStateToValue
} from "../taskSchedule";
import { CompactRepeatSettings } from "./CompactRepeatSettings";

export interface TaskSchedulePickerOptions extends TaskScheduleStateOptions {
    dateOnly?: boolean;
    compact?: boolean;
    plugin?: DidaSyncPlugin | null;
}

export interface TaskScheduleActions {
    primaryLabel: string;
    onSubmit: (value: TaskScheduleValue) => void | boolean | Promise<void | boolean>;
    onCancel: () => void;
}

export class ScopedPopup {
    static activePopup: ScopedPopup | null = null;

    static activeWithin(owner: HTMLElement | null): ScopedPopup | null {
        if (!owner) return null;
        const popup = this.activePopup;
        return popup && (owner.contains(popup.triggerElement) || owner === popup.scopeElement) ? popup : null;
    }

    triggerElement: HTMLElement | null;
    scopeElement: HTMLElement | null;
    overlay: HTMLElement | null = null;
    container: HTMLElement | null = null;
    escapeHandler: ((event: KeyboardEvent) => void) | null = null;
    repositionHandler: (() => void) | null = null;
    outsidePointerHandler: ((event: PointerEvent) => void) | null = null;
    windowBlurHandler: (() => void) | null = null;
    visibilityHandler: (() => void) | null = null;
    private resizeObserver?: ResizeObserver;
    extraClass: string;
    withOverlay: boolean;

    constructor(triggerElement: HTMLElement | null, scopeElement: HTMLElement | null = null, extraClass: string = "", withOverlay: boolean = true, private parentBackdrop: HTMLElement | null = null) {
        this.triggerElement = triggerElement;
        this.scopeElement = scopeElement;
        this.extraClass = extraClass;
        this.withOverlay = withOverlay;
    }

    open(render: (container: HTMLElement) => void): void {
        ScopedPopup.activePopup?.close();
        ScopedPopup.activePopup = this;
        if (this.withOverlay) this.overlay = document.body.createDiv("dida-calendar-overlay dida-schedule-popup-layer");
        this.container = document.body.createDiv(`dida-calendar-popup dida-schedule-popup-layer ${this.extraClass}`.trim());
        try {
            render(this.container);
            this.position();
            if (this.extraClass.split(" ").includes("dida-task-date-popup")) {
                this.resizeObserver = new ResizeObserver(() => this.position());
                this.resizeObserver.observe(this.container);
            }
            if (this.overlay) this.overlay.onclick = () => this.close();
            this.container.onclick = event => event.stopPropagation();
            this.escapeHandler = event => {
                if (event.key !== "Escape" || CompactRepeatSettings.activeWithin(this.container)) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                this.close();
            };
            this.repositionHandler = () => this.position();
            this.outsidePointerHandler = event => {
                const target = event.target as Node | null;
                if (!target || !this.container || this.container.contains(target)) return;
                if (this.parentBackdrop?.contains(target)) return;
                const targetElement = target instanceof Element ? target : target.parentElement;
                if (targetElement?.closest(".dida-compact-repeat-overlay")) return;
                this.close();
            };
            this.windowBlurHandler = () => this.close();
            this.visibilityHandler = () => {
                if (document.visibilityState === "hidden") this.close();
            };
            document.addEventListener("keydown", this.escapeHandler, true);
            document.addEventListener("pointerdown", this.outsidePointerHandler, true);
            document.addEventListener("visibilitychange", this.visibilityHandler);
            window.addEventListener("resize", this.repositionHandler, { passive: true });
            window.addEventListener("blur", this.windowBlurHandler);
            document.addEventListener("scroll", this.repositionHandler, true);
        } catch (error) {
            this.close();
            throw error;
        }
    }

    private getScopeRect(): DOMRect {
        const explicit = this.scopeElement;
        const inferred = this.triggerElement?.closest(".workspace-leaf-content, .dida-timeline-custom-window, .modal") as HTMLElement | null;
        const bounds = (explicit || inferred)?.getBoundingClientRect();
        if (!bounds) return new DOMRect(0, 0, window.innerWidth, window.innerHeight);
        const left = Math.max(0, bounds.left);
        const top = Math.max(0, bounds.top);
        const right = Math.min(window.innerWidth, bounds.right);
        const bottom = Math.min(window.innerHeight, bounds.bottom);
        return right > left && bottom > top
            ? new DOMRect(left, top, right - left, bottom - top)
            : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    }

    position(): void {
        if (!this.container) return;
        const scope = this.getScopeRect();
        this.container.setCssStyles({
            maxWidth: `${Math.max(0, scope.width - 16)}px`,
            maxHeight: `${Math.max(0, scope.height - 16)}px`
        });
        if (this.overlay) {
            this.overlay.setCssStyles({
                top: `${scope.top}px`,
                left: `${scope.left}px`,
                width: `${scope.width}px`,
                height: `${scope.height}px`
            });
        }

        const popup = this.container.getBoundingClientRect();
        const margin = 8;
        let left = scope.left + Math.max(margin, (scope.width - popup.width) / 2);
        let top = scope.top + Math.max(margin, (scope.height - popup.height) / 2);
        if (this.triggerElement) {
            const trigger = this.triggerElement.getBoundingClientRect();
            left = trigger.right - popup.width;
            top = trigger.bottom + 6;
            if (top + popup.height > scope.bottom - margin) top = trigger.top - popup.height - 6;
        }
        left = Math.max(scope.left + margin, Math.min(left, scope.right - popup.width - margin));
        top = Math.max(scope.top + margin, Math.min(top, scope.bottom - popup.height - margin));
        this.container.setCssStyles({ left: `${left}px`, top: `${top}px` });
    }

    close(): void {
        this.resizeObserver?.disconnect();
        this.resizeObserver = undefined;
        CompactRepeatSettings.activeWithin(this.container)?.close();
        if (this.escapeHandler) document.removeEventListener("keydown", this.escapeHandler, true);
        if (this.outsidePointerHandler) document.removeEventListener("pointerdown", this.outsidePointerHandler, true);
        if (this.visibilityHandler) document.removeEventListener("visibilitychange", this.visibilityHandler);
        if (this.repositionHandler) {
            window.removeEventListener("resize", this.repositionHandler);
            document.removeEventListener("scroll", this.repositionHandler, true);
        }
        if (this.windowBlurHandler) window.removeEventListener("blur", this.windowBlurHandler);
        this.overlay?.remove();
        this.container?.remove();
        this.overlay = null;
        this.container = null;
        this.escapeHandler = null;
        this.repositionHandler = null;
        this.outsidePointerHandler = null;
        this.windowBlurHandler = null;
        this.visibilityHandler = null;
        if (ScopedPopup.activePopup === this) ScopedPopup.activePopup = null;
    }
}

export class TaskSchedulePicker {
    app: App;
    plugin: DidaSyncPlugin | null;
    state: TaskScheduleState;
    dateOnly: boolean;
    private compact: boolean;
    root: HTMLElement | null = null;
    calendar: HTMLElement | null = null;
    modeSwitch: HTMLElement | null = null;
    modeButton: HTMLButtonElement | null = null;
    timeRow: HTMLElement | null = null;
    repeatButton: HTMLButtonElement | null = null;
    repeatLabel: HTMLElement | null = null;

    constructor(app: App, options: TaskSchedulePickerOptions) {
        this.app = app;
        this.plugin = options.plugin || null;
        this.state = createTaskScheduleState(options);
        this.dateOnly = options.dateOnly === true;
        this.compact = options.compact === true;
        if (this.dateOnly) this.state.isAllDay = true;
    }

    private t(key: MessageKey, params?: MessageParams): string {
        return this.plugin ? this.plugin.t(key, params) : translateDefault(key, params);
    }

    private getLanguage(): ResolvedLanguage {
        return this.plugin ? this.plugin.getUiLanguage() : "en";
    }

    render(container: HTMLElement): void {
        this.root = container.createDiv("dida-task-schedule-picker");
        if (!this.dateOnly) this.renderModeAndTime(this.root);
        this.calendar = this.root.createDiv("dida-task-schedule-calendar");
        this.renderCalendar();
        this.updateVisibility();
    }

    private renderModeAndTime(container: HTMLElement): void {
        const controls = container.createDiv("dida-task-schedule-controls");
        this.modeSwitch = controls.createDiv("dida-schedule-mode-switch");
        this.modeButton = this.modeSwitch.createEl("button", { text: this.t("schedule.allDay") });
        this.modeButton.onclick = () => {
            this.state.isAllDay = !this.state.isAllDay;
            this.state.isScheduled = true;
            this.updateVisibility();
        };

        this.timeRow = controls.createDiv("dida-task-schedule-time-row");
        this.timeRow.createSpan({ text: this.t("schedule.start") });
        const startSelect = this.createTimeSelect(this.state.startMinutes, false);
        this.timeRow.createSpan({ text: this.t("schedule.to") });
        const endSelect = this.createTimeSelect(this.state.endMinutes, true);
        startSelect.onchange = () => {
            setTaskScheduleStartMinutes(this.state, Number(startSelect.value));
            endSelect.value = String(this.state.endMinutes);
        };
        endSelect.onchange = () => {
            setTaskScheduleEndMinutes(this.state, Number(endSelect.value));
            endSelect.value = String(this.state.endMinutes);
        };
    }

    private createTimeSelect(value: number, allowEndOfDay: boolean): HTMLSelectElement {
        const select = this.timeRow!.createEl("select", { cls: "dida-task-schedule-time-select" });
        const limit = allowEndOfDay ? 1440 : 1425;
        for (let minutes = 0; minutes <= limit; minutes += TASK_SCHEDULE_STEP_MINUTES) {
            const hour = Math.floor(minutes / 60);
            const minute = minutes % 60;
            select.createEl("option", {
                value: String(minutes),
                text: minutes === 1440 ? "24:00" : `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
            });
        }
        select.value = String(value);
        return select;
    }

    private updateVisibility(): void {
        if (!this.root) return;
        this.root.toggleClass("is-unscheduled", !this.state.isScheduled);
        if (this.modeButton) {
            const currentMode = this.state.isAllDay ? this.t("schedule.allDay") : this.t("schedule.timed");
            const nextMode = this.state.isAllDay ? this.t("schedule.timed") : this.t("schedule.allDay");
            this.modeButton.textContent = currentMode;
            this.modeButton.title = this.t("schedule.switchToMode", { mode: nextMode });
            this.modeButton.setAttribute("aria-label", this.t("schedule.currentModeSwitch", { current: currentMode, next: nextMode }));
            this.modeButton.toggleClass("is-timed", !this.state.isAllDay);
        }
        this.timeRow?.setCssStyles({ display: !this.state.isAllDay && this.state.isScheduled ? "flex" : "none" });
        if (this.repeatButton) {
            this.repeatButton.disabled = !this.state.isScheduled;
        }
        if (this.repeatLabel) {
            this.repeatLabel.textContent = this.state.repeatFlag ? this.t("repeat.set") : this.t("repeat.title");
        }
        this.renderCalendar();
    }

    private renderCalendar(): void {
        if (!this.calendar) return;
        this.calendar.empty();
        const nav = this.calendar.createDiv("dida-calendar-nav");
        const prevButton = nav.createEl("button", { attr: { "aria-label": this.t("schedule.prevMonth") } });
        setIconElement(prevButton, "chevron-left");
        prevButton.onclick = () => {
            this.state.displayMonth--;
            if (this.state.displayMonth < 0) {
                this.state.displayMonth = 11;
                this.state.displayYear--;
            }
            this.renderCalendar();
        };
        const language = this.getLanguage();
        nav.createSpan({ text: formatYearMonth(this.state.displayYear, this.state.displayMonth, language), cls: "dida-calendar-month-label" });
        const nextButton = nav.createEl("button", { attr: { "aria-label": this.t("schedule.nextMonth") } });
        setIconElement(nextButton, "chevron-right");
        nextButton.onclick = () => {
            this.state.displayMonth++;
            if (this.state.displayMonth > 11) {
                this.state.displayMonth = 0;
                this.state.displayYear++;
            }
            this.renderCalendar();
        };

        const week = this.calendar.createDiv("dida-calendar-week-header");
        for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
            week.createDiv({ text: formatWeekdayNarrow(weekdayDate(dayIndex), language), cls: "dida-calendar-week-day" });
        }
        const grid = this.calendar.createDiv("dida-calendar-grid");
        const first = new Date(this.state.displayYear, this.state.displayMonth, 1);
        const cursor = new Date(first);
        cursor.setDate(1 - first.getDay());
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const daysInMonth = new Date(this.state.displayYear, this.state.displayMonth + 1, 0).getDate();
        const cellCount = this.compact ? Math.ceil((first.getDay() + daysInMonth) / 7) * 7 : 42;
        for (let index = 0; index < cellCount; index++) {
            const date = new Date(cursor);
            date.setDate(cursor.getDate() + index);
            date.setHours(0, 0, 0, 0);
            const day = grid.createDiv({ text: String(date.getDate()), cls: "dida-calendar-day" });
            if (date.getMonth() !== this.state.displayMonth) day.addClass("other-month");
            if (date.getTime() === today.getTime()) day.addClass("today");
            if (this.state.isScheduled && date.getTime() === this.state.selectedDate.getTime()) day.addClass("selected");
            day.onclick = () => {
                this.state.selectedDate = date;
                this.state.isScheduled = true;
                this.updateVisibility();
            };
        }
    }

    renderActions(container: HTMLElement, actions: TaskScheduleActions): void {
        const footer = container.createDiv("dida-calendar-buttons dida-task-schedule-actions");

        // 重复：整行按钮（左图标 + 文案 + 右箭头）
        const repeatRow = footer.createEl("button", { cls: "dida-task-schedule-repeat-row" });
        const repeatIcon = repeatRow.createSpan({ cls: "dida-task-schedule-repeat-icon" });
        setIconElement(repeatIcon, "repeat");
        this.repeatLabel = repeatRow.createSpan({ cls: "dida-task-schedule-repeat-label" });
        this.repeatLabel.textContent = this.state.repeatFlag ? this.t("repeat.set") : this.t("repeat.title");
        const repeatChevron = repeatRow.createSpan({ cls: "dida-task-schedule-repeat-chevron" });
        setIconElement(repeatChevron, "chevron-right");
        this.repeatButton = repeatRow;
        repeatRow.onclick = () => new CompactRepeatSettings(this.app, this.plugin, rule => {
            this.state.repeatFlag = rule;
            if (this.repeatLabel) this.repeatLabel.textContent = rule ? this.t("repeat.set") : this.t("repeat.title");
        }, repeatRow, this.state.repeatFlag || "").show();
        if (this.dateOnly) repeatRow.setCssStyles({ display: "none" });
        repeatRow.disabled = !this.state.isScheduled;

        // 主要动作：清除（描边）+ 确定（实心强调色）
        const mainRow = footer.createDiv("dida-task-schedule-main");
        const today = () => {
            this.state.selectedDate = new Date();
            this.state.selectedDate.setHours(0, 0, 0, 0);
            this.state.displayYear = this.state.selectedDate.getFullYear();
            this.state.displayMonth = this.state.selectedDate.getMonth();
            this.state.isScheduled = true;
            this.updateVisibility();
        };
        if (this.compact) mainRow.createEl("button", { text: this.t("schedule.today") }).onclick = today;
        const clearButton = mainRow.createEl("button", { text: this.t("schedule.clear"), cls: "dida-task-schedule-clear" });
        clearButton.onclick = () => {
            clearTaskSchedule(this.state);
            this.updateVisibility();
        };
        const primary = mainRow.createEl("button", { text: actions.primaryLabel, cls: "mod-cta dida-task-schedule-primary" });
        primary.onclick = async () => {
            primary.disabled = true;
            try {
                const result = await actions.onSubmit(taskScheduleStateToValue(this.state));
                if (result === false) primary.disabled = false;
            } catch (error) {
                primary.disabled = false;
                throw error;
            }
        };

        // 次要动作：今天 / 取消（低调文字按钮）
        if (this.compact) return;
        const extraRow = footer.createDiv("dida-task-schedule-extra");
        extraRow.createEl("button", { text: this.t("schedule.today") }).onclick = today;
        extraRow.createEl("button", { text: this.t("common.cancel") }).onclick = actions.onCancel;
    }
}
