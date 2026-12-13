import { ItemView, Modal, Notice, WorkspaceLeaf } from 'obsidian';
import DidaSyncPlugin from '../main';
import { Menu, Platform } from 'obsidian';
import { DatePickerModal } from '../modals/DatePickerModal';
import { AddTaskModal } from '../modals/AddTaskModal';
import { getCalendarCompletedFetchDecision, hasCalendarCompletedCacheForRange } from '../calendarCompletedFetch';
import { buildCalendarMonthGrid, CalendarMode, dedupeCalendarTasks, getCalendarDateKey, getCalendarMonthRange, getCalendarTaskDate, getCalendarWeekRange, getCalendarYearRange, groupTopLevelCalendarTasksByDate } from '../calendarMonth';
import { resolveTaskIndex } from '../taskIndex';
import { formatTaskLine, parseTaskLine } from '../taskLineFormat';
import { buildDidaTaskDragPayload, buildDidaTaskFilterSets, buildDidaTaskTreeIndex, buildDidaTaskTreeNode, DidaTaskTreeNode, getDidaTaskPath, getDidaTaskTreeKey, getDidaTaskTreeKeys, resolveDidaTaskCollapsedState, sortDidaTasksForTree } from '../taskTree';
import { CompletedTasksQuery, DEFAULT_SETTINGS, DidaNoteSyncRecord, DidaNoteSyncRunState, DidaTask, DUPLICATE_LOCAL_FILE_MARKER, INBOX_PROJECT_NAME, LOCAL_PROJECT_NAME, TaskScheduleInput } from '../types';
import { formatFullDate, formatMonthDay, formatMonthName, formatMonthShort, formatWeekdayNarrow, formatWeekdayShort, MessageKey, MessageParams, ResolvedLanguage, weekdayDate } from '../i18n';
import { clampMinutes, dateAtMinutes, getTimeGridDay, getTimeGridRange, gridStartMinutes, isAllDayTimeGridTask, snapDuration, snapMinutes, taskBelongsToTimeGridDate, TIME_GRID_STEP_MINUTES } from '../timeGrid';
import { appendValidatedSvg, compareProjectGroups, createTaskDetailCheckbox, debounce, getTimerRemainingSeconds, normalizePomodoroCompletionHistory, normalizePomodoroPresetMinutes, setIconElement, setTextWithIcon, translateRepeatFlag } from '../utils';

export const TASK_VIEW_TYPE = "dida-task-view";

type CalendarTaskEntry = { task: DidaTask; completed: boolean };

export class TaskView extends ItemView {
    plugin: DidaSyncPlugin;
    searchQuery: string;
    taskStatusFilter: "active" | "completed";
    completedDateFilter: "last7" | "last30" | "last90";
    isComposing: boolean;
    viewMode: string;
    debouncedSearch: (query: string) => void;
    dateFilter: string | null;
    eventCleanupHandlers: (() => void)[];
    selectedDate: Date | null;
    calendarMode: CalendarMode;
    showCompletedInCalendar: boolean;
    calendarDisplayDate: Date;
    calendarCompletedLoading: boolean;
    calendarCompletedMonthKey: string;
    calendarCompletedError: string;
    private monthPreviewObserver: ResizeObserver | undefined;
    lastOpenTaskItem: HTMLElement | null = null;
    private lastPopupClose: { anchor: HTMLElement | null; at: number } = { anchor: null, at: 0 };
    isPomodoroVisible: boolean;
    pomodoroInterval: number | null;
    pomodoroTargetEndAt: number | null;
    pomodoroAudioContext: AudioContext | null;
    pomodoroAudioNodes: AudioNode[];
    pomodoroElements: any;
    isPomodoroDurationPickerVisible: boolean;
    isPomodoroCustomInputVisible: boolean;
    pomodoroCustomMinutes: string;
    pomodoroTrendPeriod: "week" | "month" | "year";
    pomodoroState: any;
    pomodoroToggleBtn: HTMLButtonElement | null = null;
    pomodoroHostEl: HTMLElement | null = null;
    completedTasksQuery: CompletedTasksQuery;
    completedTasksLoading: boolean;
    completedTasksError: string;
    isTaskComposerOpen: boolean;
    taskComposerTitle: string;
    taskComposerProjectId: string;
    taskComposerSchedule: TaskScheduleInput | null;
    taskComposerPreviousSearchQuery: string;
    isTaskComposerSubmitting: boolean;
    taskComposerOutsidePointerHandler: ((event: PointerEvent) => void) | null;

    constructor(leaf: WorkspaceLeaf, plugin: DidaSyncPlugin) {
        super(leaf);
        this.plugin = plugin;
        this.searchQuery = "";
        this.taskStatusFilter = "active";
        this.completedDateFilter = "last7";
        this.isComposing = false;
        this.viewMode = "task";
        this.isPomodoroVisible = false;
        this.pomodoroInterval = null;
        this.pomodoroTargetEndAt = null;
        this.pomodoroAudioContext = null;
        this.pomodoroAudioNodes = [];
        this.pomodoroElements = {};
        this.isPomodoroDurationPickerVisible = false;
        this.isPomodoroCustomInputVisible = false;
        this.pomodoroCustomMinutes = "";
        this.pomodoroTrendPeriod = "week";
        this.dateFilter = null;
        this.eventCleanupHandlers = [];
        this.selectedDate = null;
        this.calendarMode = plugin.settings.defaultCalendarMode === "week"
            || plugin.settings.defaultCalendarMode === "month"
            || plugin.settings.defaultCalendarMode === "year"
            ? plugin.settings.defaultCalendarMode
            : "day";
        this.showCompletedInCalendar = plugin.settings.defaultShowCompletedInCalendar === true;
        this.calendarDisplayDate = new Date();
        this.calendarCompletedLoading = false;
        this.calendarCompletedMonthKey = "";
        this.calendarCompletedError = "";
        this.completedTasksQuery = {
            ...this.plugin.buildDefaultCompletedTaskQuery(),
            ...(this.plugin.settings.completedTasksQuery || {})
        };
        this.completedTasksLoading = false;
        this.completedTasksError = "";
        this.isTaskComposerOpen = false;
        this.taskComposerTitle = "";
        this.taskComposerProjectId = "inbox";
        this.taskComposerSchedule = null;
        this.taskComposerPreviousSearchQuery = "";
        this.isTaskComposerSubmitting = false;
        this.taskComposerOutsidePointerHandler = null;

        this.initializePomodoroState();

        this.debouncedSearch = debounce((query: string) => {
            if (this.isTaskComposerOpen) return;
            if (this.searchQuery !== query) {
                this.searchQuery = query;
                this.renderTaskList({
                    preserveSearch: true
                });
            }
        }, 300);
    }

    private resolveTaskOriginalIndex(task: { id?: string; didaId?: string | null; originalIndex?: number }) {
        return resolveTaskIndex(
            this.plugin.settings.tasks,
            task,
            typeof task.originalIndex === "number" ? task.originalIndex : undefined
        );
    }

    private getTaskChildTasks(task: DidaTask): DidaTask[] {
        const parentKeys = new Set(getDidaTaskTreeKeys(task));
        return this.plugin.settings.tasks.filter((candidate) => !!candidate.parentId && parentKeys.has(candidate.parentId));
    }

    private async toggleTaskChildrenCollapsed(task: DidaTask) {
        const taskKey = getDidaTaskTreeKey(task);
        if (!taskKey) return;
        const childTasks = this.getTaskChildTasks(task);
        if (childTasks.length === 0) return;
        const nextCollapsed = !resolveDidaTaskCollapsedState(task, childTasks.length, this.plugin.settings.childTaskCollapsedStates);
        this.plugin.settings.childTaskCollapsedStates = {
            ...(this.plugin.settings.childTaskCollapsedStates || {}),
            [taskKey]: nextCollapsed
        };
        await this.plugin.saveSettings();
        this.renderTaskList({ preserveSearch: true });
    }

    private renderChildCountControl(element: HTMLElement, completedCount: number, totalCount: number, collapsed: boolean, interactive: boolean) {
        element.empty();
        element.classList.toggle("is-collapsed", collapsed);
        element.classList.toggle("is-interactive", interactive);
        element.classList.toggle("dida-child-task-count-static", !interactive);
        element.setAttribute("data-collapsed", collapsed ? "true" : "false");

        const branchIcon = element.createSpan({ cls: "dida-child-task-count-icon" });
        setIconElement(branchIcon, "git-branch-plus");

        element.createSpan({
            cls: "dida-child-task-count-label",
            text: `${completedCount}/${totalCount}`
        });

        if (interactive) {
            const chevron = element.createSpan({ cls: "dida-child-task-count-chevron" });
            setIconElement(chevron, collapsed ? "chevron-right" : "chevron-down");
        }
    }

    private getTaskPathLabel(task: DidaTask): string {
        try {
            return getDidaTaskPath(task, this.plugin.settings.tasks || [], this.t("common.untitledTask"));
        } catch (error) {
            return task.title || this.t("common.untitledTask");
        }
    }

    private getTaskParentLabel(task: DidaTask): string {
        if (!task.parentId) return "";
        const path = this.getTaskPathLabel(task)
            .split(" / ")
            .map((part) => part.trim())
            .filter(Boolean);
        path.pop();
        return path.join(" / ");
    }

    initializePomodoroState() {
        const settings = this.getPomodoroSettings();
        this.pomodoroState = {
            phase: "focus",
            isRunning: false,
            remainingSeconds: 60 * settings.focusMinutes,
            durationSeconds: 60 * settings.focusMinutes,
            cycleFocusCount: 0
        };
    }

    getPomodoroSettings() {
        const settings = this.plugin.settings.pomodoroSettings || {};
        const merged = { ...DEFAULT_SETTINGS.pomodoroSettings, ...settings };
        merged.completionHistory = normalizePomodoroCompletionHistory(merged.completionHistory);
        return merged;
    }

    async updatePomodoroSettings(update: any) {
        const next = { ...this.getPomodoroSettings(), ...update };
        next.completionHistory = normalizePomodoroCompletionHistory(next.completionHistory);
        this.plugin.settings.pomodoroSettings = next;
        await this.plugin.saveSettings();
    }

    getPomodoroDateKey(date: Date = new Date()) {
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    }

    getPomodoroCompletionHistory() {
        const history = this.getPomodoroSettings().completionHistory;
        return history && typeof history === "object" ? history : {};
    }

    getTodayPomodoroStats() {
        const key = this.getPomodoroDateKey();
        return this.getPomodoroCompletionHistory()[key] || { sessions: 0, minutes: 0 };
    }

    async recordPomodoroCompletion(minutes: number) {
        const settings = this.getPomodoroSettings();
        const history = { ...this.getPomodoroCompletionHistory() };
        const key = this.getPomodoroDateKey();
        const stats = history[key] || { sessions: 0, minutes: 0 };
        history[key] = {
            sessions: (stats.sessions || 0) + 1,
            minutes: (stats.minutes || 0) + minutes
        };
        await this.updatePomodoroSettings({
            completionHistory: history,
            totalFocusSessions: (settings.totalFocusSessions || 0) + 1,
            totalFocusMinutes: (settings.totalFocusMinutes || 0) + minutes
        });
    }

    getPomodoroTrendData(period: "week" | "month" | "year" = this.pomodoroTrendPeriod) {
        const history = this.getPomodoroCompletionHistory();
        const now = new Date();
        const data: { label: string; minutes: number }[] = [];
        if (period === "year") {
            for (let i = 0; i < 12; i++) {
                const minutes = Object.entries(history).reduce((sum, [key, value]) => {
                    const date = new Date(`${key}T00:00:00`);
                    return date.getFullYear() === now.getFullYear() && date.getMonth() === i
                        ? sum + (value.minutes || 0)
                        : sum;
                }, 0);
                data.push({ label: formatMonthShort(i, this.getLanguage()), minutes });
            }
        } else if (period === "month") {
            const year = now.getFullYear();
            const month = now.getMonth();
            const days = new Date(year, month + 1, 0).getDate();
            for (let i = 1; i <= days; i++) {
                const date = new Date(year, month, i);
                const stats = history[this.getPomodoroDateKey(date)] || { minutes: 0 };
                data.push({ label: String(i), minutes: stats.minutes || 0 });
            }
        } else {
            for (let i = 6; i >= 0; i--) {
                const date = new Date(now);
                date.setHours(0, 0, 0, 0);
                date.setDate(now.getDate() - i);
                const key = this.getPomodoroDateKey(date);
                const stats = history[key] || { minutes: 0 };
                data.push({
                    label: formatWeekdayNarrow(date, this.getLanguage()),
                    minutes: stats.minutes || 0
                });
            }
        }
        return data;
    }

    getPomodoroTrendSectionTitle() {
        return this.t("taskView.pomodoroTrend");
    }

    getPomodoroTrendRangeLabel(period: "week" | "month" | "year" = this.pomodoroTrendPeriod) {
        return period === "month" ? this.t("taskView.period.month") : period === "year" ? this.t("taskView.period.year") : this.t("taskView.period.week");
    }

    getPomodoroTrendAxisLabel(
        item: { label: string; minutes: number },
        index: number,
        length: number,
        period: "week" | "month" | "year" = this.pomodoroTrendPeriod
    ) {
        if (period === "year") return index % 2 === 0 || index === length - 1 ? item.label : "";
        if (period !== "month") return item.label;
        const label = parseInt(item.label, 10);
        return label === 1 || label === length || label % 5 === 0 ? item.label : "";
    }

    buildPomodoroSmoothPath(points: { x: number; y: number }[]) {
        if (!points || points.length === 0) return "";
        if (points.length === 1) return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
        const xs = points.map((p) => p.x);
        const ys = points.map((p) => p.y);
        const slopes: number[] = [];
        const tangents = new Array(points.length).fill(0);
        for (let i = 0; i < points.length - 1; i++) {
            const dx = xs[i + 1] - xs[i];
            const dy = ys[i + 1] - ys[i];
            slopes.push(dx === 0 ? 0 : dy / dx);
        }
        tangents[0] = slopes[0];
        tangents[points.length - 1] = slopes[slopes.length - 1];
        for (let i = 1; i < points.length - 1; i++) {
            const prev = slopes[i - 1];
            const next = slopes[i];
            tangents[i] = prev === 0 || next === 0 || (prev > 0) !== (next > 0) ? 0 : (prev + next) / 2;
        }
        for (let i = 0; i < slopes.length; i++) {
            if (slopes[i] === 0) {
                tangents[i] = 0;
                tangents[i + 1] = 0;
            } else {
                const a = tangents[i] / slopes[i];
                const b = tangents[i + 1] / slopes[i];
                const h = Math.hypot(a, b);
                if (h > 3) {
                    const scale = 3 / h;
                    tangents[i] = scale * a * slopes[i];
                    tangents[i + 1] = scale * b * slopes[i];
                }
            }
        }
        let path = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
        for (let i = 0; i < points.length - 1; i++) {
            const p0 = points[i];
            const p1 = points[i + 1];
            const dx = p1.x - p0.x;
            const prevSlope = i > 0 ? slopes[i - 1] : slopes[i];
            const nextSlope = i < slopes.length - 1 ? slopes[i + 1] : slopes[i];
            const hasPrevSwitch = i > 0 && slopes[i - 1] !== 0 && slopes[i] !== 0 && (slopes[i - 1] > 0) !== (slopes[i] > 0);
            const hasNextSwitch = i < slopes.length - 1 && slopes[i] !== 0 && slopes[i + 1] !== 0 && (slopes[i] > 0) !== (slopes[i + 1] > 0);
            let c1 = dx / 3;
            let c2 = dx / 3;
            if (p0.y !== p1.y) {
                c1 = hasPrevSwitch ? 0.44 * dx : prevSlope !== 0 && slopes[i] !== 0 ? 0.36 * dx : c1;
                c2 = hasNextSwitch ? 0.44 * dx : nextSlope !== 0 && slopes[i] !== 0 ? 0.36 * dx : c2;
            }
            const x1 = p0.x + c1;
            const y1 = p0.y + tangents[i] * c1;
            const x2 = p1.x - c2;
            const y2 = p1.y - tangents[i + 1] * c2;
            path += ` C ${x1.toFixed(2)} ${y1.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)} ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
        }
        return path;
    }

    buildPomodoroTrendSvg(data: { label: string; minutes: number }[], period: "week" | "month" | "year" = this.pomodoroTrendPeriod) {
        const width = Math.max(period === "month" ? 220 : 320, data.length * (period === "month" ? 11 : 22));
        const availableWidth = width - 28;
        const step = data.length > 1 ? availableWidth / (data.length - 1) : availableWidth;
        const maxMinutes = Math.max(1, ...data.map((item) => item.minutes || 0));
        const points = data.map((item, index) => ({
            x: 14 + step * index,
            y: 118 - 76 * ((item.minutes || 0) / maxMinutes),
            minutes: item.minutes || 0,
            label: item.label
        }));
        const line = this.buildPomodoroSmoothPath(points);
        const area = `${line} L ${points[points.length - 1].x.toFixed(2)} 118 L ${points[0].x.toFixed(2)} 118 Z`;
        const dots = points.map((point) => `
            <circle
                cx="${point.x.toFixed(2)}"
                cy="${point.y.toFixed(2)}"
                r="2.5"
                class="dida-pomodoro-trend-dot"
                data-label="${point.label}"
                data-minutes="${point.minutes}"
            />
        `).join("");
        return {
            chartWidth: width,
            points,
            svg: `
            <svg class="dida-pomodoro-trend-svg" viewBox="0 0 ${width} 150" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                    <linearGradient id="dida-pomodoro-trend-gradient" x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0%" stop-color="rgba(92, 111, 247, 0.55)"></stop>
                        <stop offset="100%" stop-color="rgba(92, 111, 247, 0.02)"></stop>
                    </linearGradient>
                </defs>
                <path d="${area}" class="dida-pomodoro-trend-area"></path>
                <path d="${line}" class="dida-pomodoro-trend-line"></path>
                ${dots}
            </svg>
        `
        };
    }

    bindPomodoroTrendTooltip(container: HTMLElement) {
        const tooltip = container.querySelector(".dida-pomodoro-trend-tooltip") as HTMLElement | null;
        const dots = container.querySelectorAll(".dida-pomodoro-trend-dot");
        if (!tooltip || dots.length === 0) return;
        const handleEnter = (event: MouseEvent) => {
            const target = event.currentTarget as HTMLElement;
            const minutes = target.getAttribute("data-minutes") || "0";
            tooltip.textContent = this.t("taskView.minutes", { minutes });
            tooltip.classList.add("is-visible");
            const bounds = container.getBoundingClientRect();
            const left = event.clientX - bounds.left;
            const top = event.clientY - bounds.top;
            tooltip.setCssStyles({
                left: `${left}px`,
                top: `${Math.max(6, top - 16)}px`
            });
        };
        const handleLeave = () => {
            tooltip.classList.remove("is-visible");
        };
        dots.forEach((dot) => {
            dot.addEventListener("mouseenter", handleEnter as any);
            dot.addEventListener("mousemove", handleEnter as any);
            dot.addEventListener("mouseleave", handleLeave);
        });
    }

    getPomodoroSoundOptions() {
        return [
            {
                value: "none",
                label: this.t("pomodoro.noSound"),
                icon: "music"
            },
            {
                value: "rain",
                label: this.t("pomodoro.sound.rain"),
                icon: "cloud-hail"
            },
            {
                value: "stream",
                label: this.t("pomodoro.sound.stream"),
                icon: "waves"
            },
            {
                value: "forest",
                label: this.t("pomodoro.sound.forest"),
                icon: "trees"
            },
            {
                value: "white",
                label: this.t("pomodoro.sound.whiteNoise"),
                icon: "audio-lines"
            }
        ];
    }

    getPomodoroPhaseLabel(phase: "focus" | "shortBreak" | "longBreak" = this.pomodoroState.phase) {
        return phase === "shortBreak" ? this.t("pomodoro.shortBreak") : phase === "longBreak" ? this.t("pomodoro.longBreak") : this.t("pomodoro.focus");
    }

    getPomodoroPhaseDurationSeconds(phase: "focus" | "shortBreak" | "longBreak" = this.pomodoroState.phase) {
        const settings = this.getPomodoroSettings();
        if (phase === "shortBreak") return 60 * Math.max(1, settings.shortBreakMinutes || 5);
        if (phase === "longBreak") return 60 * Math.max(15, Math.min(30, settings.longBreakMinutes || 15));
        return 60 * Math.max(1, Math.min(90, settings.focusMinutes || 25));
    }

    getPomodoroHintText(phase: "focus" | "shortBreak" | "longBreak" = this.pomodoroState.phase) {
        const settings = this.getPomodoroSettings();
        return phase === "focus" || phase === "longBreak"
            ? this.t("pomodoro.adjustHint")
            : this.t("pomodoro.shortBreakHint", { minutes: Math.max(1, Math.min(15, settings.shortBreakMinutes || 5)) });
    }

    resetPomodoroPhase(phase: "focus" | "shortBreak" | "longBreak" = this.pomodoroState.phase) {
        const durationSeconds = this.getPomodoroPhaseDurationSeconds(phase);
        this.pomodoroState.phase = phase;
        this.pomodoroState.durationSeconds = durationSeconds;
        this.pomodoroState.remainingSeconds = durationSeconds;
        this.pomodoroState.isRunning = false;
        this.pomodoroTargetEndAt = null;
        this.isPomodoroDurationPickerVisible = false;
        this.isPomodoroCustomInputVisible = false;
        this.pomodoroCustomMinutes = "";
    }

    formatPomodoroTime(seconds: number) {
        const safeSeconds = Math.max(0, seconds);
        const minutes = Math.floor(safeSeconds / 60);
        const rest = safeSeconds % 60;
        return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
    }

    isPomodoroReadyToStart() {
        return !this.pomodoroState.isRunning && this.pomodoroState.remainingSeconds === this.pomodoroState.durationSeconds;
    }

    async togglePomodoroPanel() {
        if (!this.isPomodoroVisible) {
            this.isPomodoroVisible = true;
            if (this.pomodoroToggleBtn) this.pomodoroToggleBtn.classList.toggle("is-active", this.isPomodoroVisible);
            await this.renderTaskList();
        }
    }

    async exitPomodoroPanel() {
        this.isPomodoroVisible = false;
        if (this.pomodoroToggleBtn) this.pomodoroToggleBtn.classList.remove("is-active");
        await this.renderTaskList();
    }

    async openPomodoroPanelAndRevealLeaf() {
        this.isPomodoroVisible = true;
        await this.renderTaskList();
        try {
            if (this.app?.workspace && this.leaf) this.app.workspace.revealLeaf(this.leaf);
        } catch (e) { }
    }

    async startPomodoro() {
        if (this.pomodoroState.isRunning) return;
        if (this.pomodoroState.remainingSeconds <= 0) this.resetPomodoroPhase(this.pomodoroState.phase);
        this.pomodoroState.isRunning = true;
        this.isPomodoroDurationPickerVisible = false;
        this.isPomodoroCustomInputVisible = false;
        this.pomodoroTargetEndAt = Date.now() + this.pomodoroState.remainingSeconds * 1000;
        this.clearPomodoroInterval();
        this.pomodoroInterval = window.setInterval(() => this.handlePomodoroTick(), 250);
        await this.startPomodoroBackgroundSound().catch(() => { });
        this.renderPomodoroPanel();
        this.updatePomodoroUI();
    }

    pausePomodoro() {
        if (!this.pomodoroState.isRunning) return;
        const remaining = getTimerRemainingSeconds(this.pomodoroTargetEndAt);
        this.pomodoroState.remainingSeconds = remaining;
        this.pomodoroState.isRunning = false;
        this.pomodoroTargetEndAt = null;
        this.clearPomodoroInterval();
        this.stopPomodoroBackgroundSound();
        this.updatePomodoroUI();
    }

    stopPomodoro() {
        this.pausePomodoro();
        this.resetPomodoroPhase("focus");
        this.renderPomodoroPanel();
        this.updatePomodoroUI();
    }

    clearPomodoroInterval() {
        if (this.pomodoroInterval) {
            window.clearInterval(this.pomodoroInterval);
            this.pomodoroInterval = null;
        }
    }

    handlePomodoroTick() {
        if (!this.pomodoroState.isRunning || !this.pomodoroTargetEndAt) return;
        const remaining = getTimerRemainingSeconds(this.pomodoroTargetEndAt);
        if (remaining !== this.pomodoroState.remainingSeconds) {
            this.pomodoroState.remainingSeconds = remaining;
            this.updatePomodoroUI();
        }
        if (remaining <= 0) this.completePomodoroPhase();
    }

    async completePomodoroPhase() {
        const phase = this.pomodoroState.phase;
        const minutes = Math.round(this.pomodoroState.durationSeconds / 60);
        this.clearPomodoroInterval();
        this.stopPomodoroBackgroundSound();
        this.pomodoroState.isRunning = false;
        this.pomodoroTargetEndAt = null;
        this.pomodoroState.remainingSeconds = 0;
        if (phase === "focus") {
            const count = this.pomodoroState.cycleFocusCount + 1;
            const isLongBreak = count >= 4;
            this.pomodoroState.cycleFocusCount = isLongBreak ? 0 : count;
            await this.recordPomodoroCompletion(minutes);
            this.resetPomodoroPhase(isLongBreak ? "longBreak" : "shortBreak");
            new Notice(isLongBreak ? this.t("pomodoro.longBreakStarted") : this.t("pomodoro.shortBreakDoneLong"));
        } else {
            this.resetPomodoroPhase("focus");
            new Notice(this.t("pomodoro.breakDone"));
        }
        await this.openPomodoroPanelAndRevealLeaf();
        this.updatePomodoroUI();
    }

    async cyclePomodoroSound() {
        const options = this.getPomodoroSoundOptions();
        const settings = this.getPomodoroSettings();
        const currentIndex = options.findIndex((item) => item.value === settings.selectedSound);
        const next = options[(currentIndex + 1 + options.length) % options.length];
        await this.updatePomodoroSettings({ selectedSound: next.value });
        if (this.pomodoroState.isRunning) await this.startPomodoroBackgroundSound().catch(() => { });
        else this.stopPomodoroBackgroundSound();
        this.updatePomodoroUI();
    }

    async editPomodoroDuration() {
        const phase = this.pomodoroState.phase;
        if (phase === "focus" || phase === "longBreak") {
            this.isPomodoroDurationPickerVisible = !this.isPomodoroDurationPickerVisible;
            if (!this.isPomodoroDurationPickerVisible) {
                this.isPomodoroCustomInputVisible = false;
                this.pomodoroCustomMinutes = "";
            }
            this.renderPomodoroPanel();
        } else {
            new Notice(this.t("pomodoro.adjustInSettings"));
        }
    }

    getPomodoroDurationPickerConfig() {
        if (this.pomodoroState.phase === "longBreak") {
            const settings = this.getPomodoroSettings();
            return {
                title: this.t("pomodoro.startFromLongPreset"),
                minMinutes: 15,
                maxMinutes: 30,
                defaults: DEFAULT_SETTINGS.pomodoroSettings.longBreakPresetMinutes,
                presets: normalizePomodoroPresetMinutes(
                    settings.longBreakPresetMinutes,
                    15,
                    30,
                    DEFAULT_SETTINGS.pomodoroSettings.longBreakPresetMinutes
                )
            };
        }
        const settings = this.getPomodoroSettings();
        return {
            title: this.t("pomodoro.startFromFocusPreset"),
            minMinutes: 1,
            maxMinutes: 90,
            defaults: DEFAULT_SETTINGS.pomodoroSettings.focusPresetMinutes,
            presets: normalizePomodoroPresetMinutes(
                settings.focusPresetMinutes,
                1,
                90,
                DEFAULT_SETTINGS.pomodoroSettings.focusPresetMinutes
            )
        };
    }

    async removePomodoroPresetMinutes(value: number) {
        const config = this.getPomodoroDurationPickerConfig();
        if (config.defaults.includes(value)) return;
        const settings = this.getPomodoroSettings();
        if (this.pomodoroState.phase === "longBreak") {
            const next = normalizePomodoroPresetMinutes(
                (settings.longBreakPresetMinutes || []).filter((item) => item !== value),
                config.minMinutes,
                config.maxMinutes,
                config.defaults
            );
            await this.updatePomodoroSettings({ longBreakPresetMinutes: next });
        } else {
            const next = normalizePomodoroPresetMinutes(
                (settings.focusPresetMinutes || []).filter((item) => item !== value),
                config.minMinutes,
                config.maxMinutes,
                config.defaults
            );
            await this.updatePomodoroSettings({ focusPresetMinutes: next });
        }
        this.renderPomodoroPanel();
        this.updatePomodoroUI();
    }

    async applyPomodoroDurationSelection(value: number) {
        const config = this.getPomodoroDurationPickerConfig();
        if (!Number.isFinite(value) || value < config.minMinutes || value > config.maxMinutes) {
            new Notice(this.t("taskView.enterMinutesRange", { min: config.minMinutes, max: config.maxMinutes }));
            return;
        }
        if (this.pomodoroState.phase === "longBreak") {
            const settings = this.getPomodoroSettings();
            const presets = normalizePomodoroPresetMinutes(
                [...(settings.longBreakPresetMinutes || []), value],
                config.minMinutes,
                config.maxMinutes,
                DEFAULT_SETTINGS.pomodoroSettings.longBreakPresetMinutes
            );
            await this.updatePomodoroSettings({ longBreakMinutes: value, longBreakPresetMinutes: presets });
            this.pausePomodoro();
            this.resetPomodoroPhase("longBreak");
        } else {
            const settings = this.getPomodoroSettings();
            const presets = normalizePomodoroPresetMinutes(
                [...(settings.focusPresetMinutes || []), value],
                config.minMinutes,
                config.maxMinutes,
                DEFAULT_SETTINGS.pomodoroSettings.focusPresetMinutes
            );
            await this.updatePomodoroSettings({ focusMinutes: value, focusPresetMinutes: presets });
            this.pausePomodoro();
            this.resetPomodoroPhase("focus");
        }
        this.isPomodoroDurationPickerVisible = false;
        this.isPomodoroCustomInputVisible = false;
        this.pomodoroCustomMinutes = "";
        this.renderPomodoroPanel();
        this.updatePomodoroUI();
    }

    async submitPomodoroCustomDuration() {
        const value = parseInt(this.pomodoroCustomMinutes, 10);
        await this.applyPomodoroDurationSelection(value);
    }

    closePomodoroDurationPicker() {
        this.isPomodoroDurationPickerVisible = false;
        this.isPomodoroCustomInputVisible = false;
        this.pomodoroCustomMinutes = "";
        this.renderPomodoroPanel();
    }

    async startPomodoroBackgroundSound() {
        this.stopPomodoroBackgroundSound();
        const settings = this.getPomodoroSettings();
        if (!this.pomodoroState.isRunning || settings.selectedSound === "none") return;
        const AudioContextCtor: typeof AudioContext | undefined = (window as any).AudioContext || (window as any).webkitAudioContext;
        if (!AudioContextCtor) return;
        if (!this.pomodoroAudioContext) this.pomodoroAudioContext = new AudioContextCtor();
        if (this.pomodoroAudioContext.state === "suspended") {
            try {
                await this.pomodoroAudioContext.resume();
            } catch (e) {
                return;
            }
        }
        if (settings.selectedSound === "forest") {
            this.pomodoroAudioNodes = this.createPomodoroForestNodes(this.pomodoroAudioContext);
            return;
        }
        const source = this.pomodoroAudioContext.createBufferSource();
        source.buffer = this.createPomodoroNoiseBuffer(
            this.pomodoroAudioContext,
            settings.selectedSound === "stream" ? "brown" : "white"
        );
        source.loop = true;
        const filter = this.pomodoroAudioContext.createBiquadFilter();
        const gain = this.pomodoroAudioContext.createGain();
        if (settings.selectedSound === "rain") {
            filter.type = "highpass";
            filter.frequency.value = 900;
            gain.gain.value = 0.015;
        } else if (settings.selectedSound === "stream") {
            filter.type = "lowpass";
            filter.frequency.value = 500;
            gain.gain.value = 0.03;
        } else {
            filter.type = "bandpass";
            filter.frequency.value = 1200;
            gain.gain.value = 0.018;
        }
        source.connect(filter);
        filter.connect(gain);
        gain.connect(this.pomodoroAudioContext.destination);
        source.start();
        this.pomodoroAudioNodes = [source, filter, gain];
    }

    stopPomodoroBackgroundSound() {
        if (!this.pomodoroAudioNodes || this.pomodoroAudioNodes.length === 0) return;
        this.pomodoroAudioNodes.forEach((node) => {
            try {
                if (typeof (node as any).stop === "function") (node as any).stop();
            } catch (e) { }
            try {
                if (typeof (node as any).disconnect === "function") (node as any).disconnect();
            } catch (e) { }
        });
        this.pomodoroAudioNodes = [];
    }

    createPomodoroNoiseBuffer(context: AudioContext, type: "white" | "brown" = "white") {
        const length = 4 * context.sampleRate;
        const buffer = context.createBuffer(1, length, context.sampleRate);
        const data = buffer.getChannelData(0);
        let last = 0;
        for (let i = 0; i < length; i++) {
            const value = 2 * Math.random() - 1;
            if (type === "brown") {
                last = (last + 0.02 * value) / 1.02;
                data[i] = 3.5 * last;
            } else {
                data[i] = value;
            }
        }
        return buffer;
    }

    createPomodoroForestNodes(context: AudioContext) {
        const nodes: AudioNode[] = [];
        const noise = context.createBufferSource();
        noise.buffer = this.createPomodoroNoiseBuffer(context, "brown");
        noise.loop = true;
        const filter = context.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 900;
        filter.Q.value = 0.35;
        const gain = context.createGain();
        gain.gain.value = 0.016;
        noise.connect(filter);
        filter.connect(gain);
        gain.connect(context.destination);
        noise.start();
        nodes.push(noise, filter, gain);

        const bird = context.createBufferSource();
        bird.buffer = this.createPomodoroBirdBuffer(context);
        bird.loop = true;
        const birdFilter = context.createBiquadFilter();
        birdFilter.type = "highpass";
        birdFilter.frequency.value = 1400;
        const birdGain = context.createGain();
        birdGain.gain.value = 0.03;
        bird.connect(birdFilter);
        birdFilter.connect(birdGain);
        birdGain.connect(context.destination);
        bird.start();
        nodes.push(bird, birdFilter, birdGain);
        return nodes;
    }

    createPomodoroBirdBuffer(context: AudioContext) {
        const length = 6 * context.sampleRate;
        const buffer = context.createBuffer(1, length, context.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < length; i++) data[i] = 0.004 * (2 * Math.random() - 1);
        [
            { start: 0.45, duration: 0.16, from: 2400, to: 3200 },
            { start: 0.78, duration: 0.1, from: 3100, to: 2700 },
            { start: 2.1, duration: 0.18, from: 2200, to: 3600 },
            { start: 3.35, duration: 0.12, from: 2800, to: 3400 },
            { start: 4.62, duration: 0.14, from: 2500, to: 3000 }
        ].forEach((segment) => {
            const start = Math.floor(segment.start * context.sampleRate);
            const duration = Math.floor(segment.duration * context.sampleRate);
            for (let i = 0; i < duration && start + i < length; i++) {
                const progress = i / duration;
                const freq = segment.from + (segment.to - segment.from) * progress;
                const amp = Math.sin(Math.PI * progress);
                const phase = 2 * Math.PI * freq * (i / context.sampleRate);
                data[start + i] += Math.sin(phase) * amp * 0.08;
            }
        });
        return buffer;
    }

    renderPomodoroPanel() {
        if (!this.pomodoroHostEl) return;
        this.pomodoroHostEl.empty();
        this.pomodoroElements = {};
        if (!this.isPomodoroVisible) return;
        this.getPomodoroSettings();
        const stats = this.getTodayPomodoroStats();
        const panel = this.pomodoroHostEl.createDiv("dida-pomodoro-panel");
        const summary = panel.createDiv("dida-pomodoro-summary");
        summary.textContent = this.t("pomodoro.todaySummary", { sessions: stats.sessions || 0, minutes: stats.minutes || 0 });

        const ringCard = panel.createDiv("dida-pomodoro-ring-card");
        let progressCircle: SVGCircleElement | null = null;
        let phaseEl: HTMLElement | null = null;
        let timeEl: HTMLElement | null = null;
        let hintEl: HTMLElement | null = null;

        if (!this.isPomodoroDurationPickerVisible || (this.pomodoroState.phase !== "focus" && this.pomodoroState.phase !== "longBreak")) {
            const ringButton = ringCard.createDiv("dida-pomodoro-ring-button");
            const ringSvg = ringButton.createSvg("svg", {
                cls: "dida-pomodoro-ring",
                attr: { viewBox: "0 0 120 120", "aria-hidden": "true" }
            });
            ringSvg.createSvg("circle", {
                cls: "dida-pomodoro-ring-track",
                attr: { cx: "60", cy: "60", r: "52" }
            });
            progressCircle = ringSvg.createSvg("circle", {
                cls: "dida-pomodoro-ring-progress",
                attr: { cx: "60", cy: "60", r: "52" }
            }) as SVGCircleElement;
            const ringCenter = ringButton.createSpan({ cls: "dida-pomodoro-ring-center" });
            phaseEl = ringCenter.createSpan({ cls: "dida-pomodoro-phase" });
            timeEl = ringCenter.createSpan({ cls: "dida-pomodoro-time" });
            hintEl = ringCenter.createSpan({ cls: "dida-pomodoro-hint" });
            if (timeEl) {
                timeEl.title = this.getPomodoroHintText(this.pomodoroState.phase);
                timeEl.setAttribute("role", "button");
                timeEl.setAttribute("tabindex", "0");
                timeEl.addEventListener("click", async (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    await this.editPomodoroDuration();
                });
                timeEl.addEventListener("keydown", async (event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    await this.editPomodoroDuration();
                });
            }
        } else {
            const config = this.getPomodoroDurationPickerConfig();
            const picker = ringCard.createDiv("dida-pomodoro-picker");
            const header = picker.createDiv("dida-pomodoro-picker-header");
            header.createDiv({ cls: "dida-pomodoro-picker-title", text: config.title });
            const closeBtn = header.createEl("button", { cls: "dida-pomodoro-picker-close-btn", text: "×" });
            closeBtn.type = "button";
            closeBtn.title = this.t("pomodoro.closePicker");
            closeBtn.addEventListener("click", () => this.closePomodoroDurationPicker());

            const grid = picker.createDiv("dida-pomodoro-picker-grid");
            config.presets.forEach((value) => {
                const option = grid.createEl("button", { cls: "dida-pomodoro-picker-option", text: `${value}:00` });
                option.type = "button";
                option.addEventListener("click", async () => this.applyPomodoroDurationSelection(value));
                if (!config.defaults.includes(value)) {
                    option.classList.add("is-removable");
                    const removeBtn = option.createEl("button", { cls: "dida-pomodoro-picker-remove-btn", text: "−" });
                    removeBtn.type = "button";
                    removeBtn.title = this.t("common.delete");
                    removeBtn.setAttribute("aria-label", this.t("pomodoro.removeOption", { minutes: value }));
                    removeBtn.addEventListener("click", async (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        await this.removePomodoroPresetMinutes(value);
                    });
                }
            });
            const customToggle = grid.createEl("button", {
                cls: "dida-pomodoro-picker-option dida-pomodoro-picker-custom-toggle",
                text: "+"
            });
            customToggle.type = "button";
            customToggle.title = this.t("pomodoro.customDuration");
            customToggle.addEventListener("click", () => {
                this.isPomodoroCustomInputVisible = !this.isPomodoroCustomInputVisible;
                if (!this.isPomodoroCustomInputVisible) this.pomodoroCustomMinutes = "";
                this.renderPomodoroPanel();
            });
            if (this.isPomodoroCustomInputVisible) {
                const row = picker.createDiv("dida-pomodoro-picker-custom-row");
                const input = row.createEl("input", {
                    type: "number",
                    cls: "dida-pomodoro-picker-custom-input",
                    placeholder: this.t("taskView.minutesRange", { min: config.minMinutes, max: config.maxMinutes })
                });
                input.min = String(config.minMinutes);
                input.max = String(config.maxMinutes);
                input.step = "1";
                input.value = this.pomodoroCustomMinutes;
                input.addEventListener("input", (event: any) => {
                    this.pomodoroCustomMinutes = event.target.value;
                });
                input.addEventListener("keydown", async (event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        await this.submitPomodoroCustomDuration();
                    }
                });
                const applyBtn = row.createEl("button", { cls: "dida-pomodoro-picker-apply-btn", text: this.t("common.confirm") });
                applyBtn.type = "button";
                applyBtn.addEventListener("click", async () => this.submitPomodoroCustomDuration());
            }
        }

        const controls = panel.createDiv("dida-pomodoro-controls");
        const readyToStart = this.isPomodoroReadyToStart();
        const isBreakPhase = this.pomodoroState.phase === "shortBreak" || this.pomodoroState.phase === "longBreak";
        if (readyToStart && isBreakPhase) controls.classList.add("is-break-ready");

        if (readyToStart) {
            const startBtn = controls.createEl("button", {
                cls: "dida-pomodoro-control-btn dida-pomodoro-primary-btn dida-pomodoro-single-start-btn"
            });
            startBtn.type = "button";
            startBtn.title = this.t("pomodoro.start");
            startBtn.textContent = this.t("pomodoro.start");
            startBtn.addEventListener("click", async () => this.startPomodoro());
            if (isBreakPhase) {
                const stopBreak = controls.createEl("button", { cls: "dida-pomodoro-control-btn" });
                stopBreak.type = "button";
                stopBreak.title = this.t("pomodoro.stopBreakAndFocus");
                setIconElement(stopBreak, "square");
                stopBreak.addEventListener("click", () => this.stopPomodoro());
            }
        } else {
            const toggleBtn = controls.createEl("button", {
                cls: "dida-pomodoro-control-btn dida-pomodoro-primary-btn"
            });
            toggleBtn.type = "button";
            toggleBtn.addEventListener("click", async () => {
                if (this.pomodoroState.isRunning) this.pausePomodoro();
                else await this.startPomodoro();
            });
            const stopBtn = controls.createEl("button", { cls: "dida-pomodoro-control-btn" });
            stopBtn.type = "button";
            stopBtn.title = this.t("pomodoro.stop");
            setIconElement(stopBtn, "square");
            stopBtn.addEventListener("click", () => this.stopPomodoro());
            const soundBtn = controls.createEl("button", { cls: "dida-pomodoro-control-btn" });
            soundBtn.type = "button";
            soundBtn.title = this.t("pomodoro.switchSound");
            soundBtn.addEventListener("click", async () => this.cyclePomodoroSound());
            this.pomodoroElements = {
                wrapper: panel,
                toggleBtn,
                soundBtn,
                progressCircle,
                phaseEl,
                timeEl,
                hintEl,
                summaryEl: summary
            };
        }

        if (readyToStart) {
            this.pomodoroElements = {
                wrapper: panel,
                toggleBtn: null,
                soundBtn: null,
                progressCircle,
                phaseEl,
                timeEl,
                hintEl,
                summaryEl: summary
            };
        }

        const trendSection = panel.createDiv("dida-pomodoro-trend-section");
        const trendHeader = trendSection.createDiv("dida-pomodoro-trend-header");
        trendHeader.createDiv({ cls: "dida-pomodoro-trend-title", text: this.getPomodoroTrendSectionTitle() });
        const tabs = trendHeader.createDiv("dida-pomodoro-trend-tabs");
        [
            { key: "week", label: this.t("pomodoro.range.week") },
            { key: "month", label: this.t("pomodoro.range.month") },
            { key: "year", label: this.t("pomodoro.range.year") }
        ].forEach((item) => {
            const tab = tabs.createEl("button", {
                cls: `dida-pomodoro-trend-tab${this.pomodoroTrendPeriod === item.key ? " is-active" : ""}`,
                text: item.label
            });
            tab.type = "button";
            tab.addEventListener("click", () => {
                this.pomodoroTrendPeriod = item.key as "week" | "month" | "year";
                this.renderPomodoroPanel();
            });
        });
        const trendData = this.getPomodoroTrendData();
        const chart = trendSection.createDiv("dida-pomodoro-trend-chart");
        const plot = chart.createDiv("dida-pomodoro-trend-plot");
        const svgData = this.buildPomodoroTrendSvg(trendData, this.pomodoroTrendPeriod);
        plot.setCssStyles({
            width: `${svgData.chartWidth}px`,
            minWidth: `${svgData.chartWidth}px`
        });
        appendValidatedSvg(plot, svgData.svg);
        trendSection.createDiv("dida-pomodoro-trend-tooltip");
        const axis = chart.createDiv("dida-pomodoro-trend-axis");
        axis.setCssStyles({
            width: `${svgData.chartWidth}px`,
            minWidth: `${svgData.chartWidth}px`
        });
        svgData.points.forEach((point, index) => {
            const item = trendData[index];
            const label = axis.createDiv("dida-pomodoro-trend-axis-item");
            label.setCssStyles({ left: `${point.x}px` });
            label.createDiv("dida-pomodoro-trend-label").textContent = this.getPomodoroTrendAxisLabel(item, index, trendData.length);
        });
        this.bindPomodoroTrendTooltip(trendSection);
        this.updatePomodoroUI();
    }

    updatePomodoroUI() {
        if (!this.pomodoroElements || !this.pomodoroElements.wrapper) return;
        const settings = this.getPomodoroSettings();
        const stats = this.getTodayPomodoroStats();
        const duration = Math.max(1, this.pomodoroState.durationSeconds);
        const remaining = Math.max(0, this.pomodoroState.remainingSeconds);
        const progress = Math.min(1, Math.max(0, (duration - remaining) / duration));
        const circumference = 2 * Math.PI * 52;
        if (this.pomodoroElements.progressCircle) {
            this.pomodoroElements.progressCircle.setAttribute("stroke-dasharray", `${circumference}`);
            this.pomodoroElements.progressCircle.setAttribute("stroke-dashoffset", `${circumference * (1 - progress)}`);
        }
        this.pomodoroElements.wrapper?.setAttribute("data-phase", this.pomodoroState.phase);
        if (this.pomodoroElements.phaseEl) this.pomodoroElements.phaseEl.textContent = this.getPomodoroPhaseLabel();
        if (this.pomodoroElements.timeEl) this.pomodoroElements.timeEl.textContent = this.formatPomodoroTime(remaining);
        if (this.pomodoroElements.hintEl) this.pomodoroElements.hintEl.textContent = this.getPomodoroHintText(this.pomodoroState.phase);
        if (this.pomodoroElements.timeEl) this.pomodoroElements.timeEl.title = this.getPomodoroHintText(this.pomodoroState.phase);
        const sound = this.getPomodoroSoundOptions().find((item) => item.value === settings.selectedSound);
        if (this.pomodoroElements.summaryEl) {
            this.pomodoroElements.summaryEl.textContent = this.t("pomodoro.todaySummary", { sessions: stats.sessions || 0, minutes: stats.minutes || 0 });
        }
        if (this.pomodoroElements.toggleBtn) {
            this.pomodoroElements.toggleBtn.title = this.pomodoroState.isRunning ? this.t("pomodoro.pause") : this.t("pomodoro.resume");
            setIconElement(this.pomodoroElements.toggleBtn, this.pomodoroState.isRunning ? "pause" : "play");
        }
        if (this.pomodoroElements.soundBtn) {
            this.pomodoroElements.soundBtn.title = sound ? sound.label : this.t("pomodoro.noSound");
            setIconElement(this.pomodoroElements.soundBtn, sound ? sound.icon : "music");
        }
    }

    async checkPluginStatusAndNotify() {
        return this.plugin.checkPluginStatusAndNotify();
    }

    getViewType() {
        return TASK_VIEW_TYPE;
    }

    getDisplayText() {
        return this.t("taskView.headerTitle");
    }

    getIcon() {
        return "check-square";
    }

    private t(key: MessageKey, params?: MessageParams): string {
        return this.plugin.t(key, params);
    }

    private getLanguage(): ResolvedLanguage {
        return this.plugin.getUiLanguage();
    }

    /** `周一` / `Mon` — matches the wording used in date summaries. */
    private getWeekdayTitle(date: Date): string {
        const language = this.getLanguage();
        return language === "zh"
            ? "周" + formatWeekdayNarrow(date, language)
            : formatWeekdayShort(date, language);
    }

    /** Compact weekday header labels. */
    private getWeekdayHeaderLabels(startOnMonday: boolean): string[] {
        const language = this.getLanguage();
        return Array.from({ length: 7 }, (_, index) =>
            formatWeekdayNarrow(weekdayDate((index + (startOnMonday ? 1 : 0)) % 7), language));
    }

    /** Title for the week range header, e.g. `Sep 14–20, 2026` or `9月28日–10月4日`. */
    private getWeekRangeTitle(startDate: Date, endDate: Date, sameMonth: boolean): string {
        const language = this.getLanguage();
        if (sameMonth) {
            return this.t("taskView.weekRangeSameMonth", {
                month: formatMonthShort(startDate.getMonth(), language),
                start: startDate.getDate(),
                end: endDate.getDate(),
                year: startDate.getFullYear()
            });
        }
        return this.t("taskView.weekRangeCrossMonth", {
            startMonth: formatMonthShort(startDate.getMonth(), language),
            startDay: startDate.getDate(),
            endMonth: formatMonthShort(endDate.getMonth(), language),
            endDay: endDate.getDate()
        });
    }

    renderTaskTitleContent(container: HTMLElement, content: string) {
        while (container.firstChild) container.removeChild(container.firstChild);

        const footnoteRegex = /\[\^([^\]]+)\]/g;
        let lastIndex = 0;
        let match;

        const processText = (parent: HTMLElement, text: string) => {
            if (text) {
                const tagRegex = /#[^\s#]+/g;
                let tagLastIndex = 0;
                let tagMatch;

                while ((tagMatch = tagRegex.exec(text)) !== null) {
                    if (tagMatch.index > tagLastIndex) {
                        parent.appendChild(document.createTextNode(text.slice(tagLastIndex, tagMatch.index)));
                    }
                    parent.createSpan({
                        cls: "dida-task-tag",
                        text: tagMatch[0]
                    });
                    tagLastIndex = tagMatch.index + tagMatch[0].length;
                }

                if (tagLastIndex < text.length) {
                    parent.appendChild(document.createTextNode(text.slice(tagLastIndex)));
                }
            }
        };

        while ((match = footnoteRegex.exec(content)) !== null) {
            if (match.index > lastIndex) {
                processText(container, content.slice(lastIndex, match.index));
            }
            container.createEl("sup", {
                cls: "dida-task-footnote"
            }).textContent = `[${match[1]}]`;
            lastIndex = match.index + match[0].length;
        }

        if (lastIndex < content.length) {
            processText(container, content.slice(lastIndex));
        }
    }

    async onOpen() {
        const container = this.containerEl.children[1];
        container.empty();
        container.addClass("dida-task-view");
        this.viewMode = this.plugin.settings.defaultViewMode || "task";
        const handleVisibilityChange = () => {
            if (!this.pomodoroState.isRunning || !this.pomodoroTargetEndAt) return;
            if (document.visibilityState === "hidden") {
                this.clearPomodoroInterval();
                this.stopPomodoroBackgroundSound();
                return;
            }
            this.handlePomodoroTick();
            if (this.pomodoroState.isRunning && !this.pomodoroInterval) {
                this.pomodoroInterval = window.setInterval(() => this.handlePomodoroTick(), 250);
                void this.startPomodoroBackgroundSound().catch(() => { });
            }
        };
        document.addEventListener("visibilitychange", handleVisibilityChange);
        this.eventCleanupHandlers.push(() => document.removeEventListener("visibilitychange", handleVisibilityChange));
        this.renderTaskList();
    }

    async onClose() {
        this.monthPreviewObserver?.disconnect();
        this.monthPreviewObserver = undefined;
        this.clearPomodoroInterval();
        this.stopPomodoroBackgroundSound();
        this.removeTaskComposerOutsidePointerHandler();
        this.pomodoroState.isRunning = false;
        this.pomodoroTargetEndAt = null;
        if (this.eventCleanupHandlers) {
            this.eventCleanupHandlers.forEach((cleanup) => cleanup());
            this.eventCleanupHandlers = [];
        }
    }

    taskMatchesCurrentFilters(task: DidaTask, projectName: string) {
        if (this.dateFilter) {
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const taskDate = task.startDate ? new Date(task.startDate) : null;
            if (taskDate) taskDate.setHours(0, 0, 0, 0);

            let show = false;
            if (this.dateFilter === "overdue") {
                show = !!(taskDate && taskDate < today);
            } else if (this.dateFilter === "today") {
                show = !!(taskDate && taskDate.getTime() === today.getTime());
            } else if (this.dateFilter === "next3days") {
                const next3 = new Date(today);
                next3.setDate(next3.getDate() + 2);
                show = !!(taskDate && taskDate >= today && taskDate <= next3);
            } else if (this.dateFilter === "next7days") {
                const next7 = new Date(today);
                next7.setDate(next7.getDate() + 6);
                show = !!(taskDate && taskDate >= today && taskDate <= next7);
            }
            if (!show) return false;
        }

        if (this.searchQuery && this.searchQuery.trim()) {
            const query = this.searchQuery.toLowerCase().trim();
            const title = (task.title || "").toLowerCase();
            const content = (task.content || task.desc || "").toLowerCase();
            const pName = projectName.toLowerCase();
            if (!title.includes(query) && !content.includes(query) && !pName.includes(query)) return false;
        }

        return true;
    }

    hasActiveTaskFilter() {
        return !!((this.searchQuery && this.searchQuery.trim()) || this.dateFilter);
    }

    getTaskDateFilterOptions() {
        return this.taskStatusFilter === "completed"
            ? [
                { label: this.t("taskView.dateFilter.last7"), value: "last7" },
                { label: this.t("taskView.dateFilter.last30"), value: "last30" },
                { label: this.t("taskView.dateFilter.last90"), value: "last90" }
            ]
            : [
                { label: this.t("taskView.dateFilter.all"), value: "" },
                { label: this.t("taskView.dateFilter.overdue"), value: "overdue" },
                { label: this.t("taskView.dateFilter.today"), value: "today" },
                { label: this.t("taskView.dateFilter.next3days"), value: "next3days" },
                { label: this.t("taskView.dateFilter.next7days"), value: "next7days" }
            ];
    }

    getCurrentTaskDateFilterValue() {
        return this.taskStatusFilter === "completed" ? this.completedDateFilter : (this.dateFilter || "");
    }

    getCurrentTaskDateFilterLabel() {
        const currentValue = this.getCurrentTaskDateFilterValue();
        return this.getTaskDateFilterOptions().find((option) => option.value === currentValue)?.label || this.t("taskView.dateFilter.none");
    }

    applyTaskDateFilter(value: string) {
        if (this.taskStatusFilter === "completed") {
            this.completedDateFilter = value === "last90" || value === "last30" ? value : "last7";
            this.completedTasksQuery = this.buildCompletedTaskQueryFromDateFilter();
            this.renderTaskList({ preserveSearch: true });
            void this.refreshCompletedTasksInline();
            return;
        }
        this.dateFilter = value || null;
        this.renderTaskList({ preserveSearch: true });
    }

    openTaskDateFilterMenu(trigger: HTMLElement) {
        const menu = new Menu();
        menu.setUseNativeMenu(false);
        const currentValue = this.getCurrentTaskDateFilterValue();
        this.getTaskDateFilterOptions().forEach((option) => {
            menu.addItem((item) => item
                .setTitle(option.label)
                .setChecked(option.value === currentValue)
                .onClick(() => this.applyTaskDateFilter(option.value)));
        });
        const rect = trigger.getBoundingClientRect();
        const menuWidth = 160;
        menu.showAtPosition({
            x: Math.round(Math.max(8, rect.right - menuWidth)),
            y: Math.round(rect.bottom + 4),
            width: menuWidth,
            overlap: false
        });
    }

    formatDateOnly(date: Date) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, "0");
        const d = String(date.getDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
    }

    private createDefaultTaskComposerSchedule(): TaskScheduleInput {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const date = today.toISOString();
        return { startDate: date, dueDate: date, isAllDay: true, repeatFlag: null };
    }

    private getTaskComposerScheduleLabel(): string {
        const schedule = this.taskComposerSchedule;
        const start = schedule?.startDate ? new Date(schedule.startDate) : null;
        if (!start || Number.isNaN(start.getTime())) return this.t("taskView.noDateSet");

        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const selectedDate = new Date(start);
        selectedDate.setHours(0, 0, 0, 0);
        const dayDiff = Math.round((selectedDate.getTime() - today.getTime()) / 86400000);
        const weekdayLabel = this.getWeekdayTitle(start);
        const startOfWeek = (date: Date) => {
            const value = new Date(date);
            value.setDate(value.getDate() - ((value.getDay() + 6) % 7));
            return value.getTime();
        };
        const weekDiff = Math.round((startOfWeek(selectedDate) - startOfWeek(today)) / (7 * 86400000));
        const dateLabel = dayDiff === 0 ? this.t("taskView.dueToday")
            : dayDiff === 1 ? this.t("taskView.dueTomorrow")
                : dayDiff === 2 ? this.t("taskView.dueDayAfterTomorrow")
                    : weekDiff === 0 && dayDiff > 0 ? weekdayLabel
                        : weekDiff === 1 ? this.t("taskView.weekdayNext", { weekday: weekdayLabel })
                            : formatMonthDay(start, this.getLanguage());
        if (schedule?.isAllDay) return dateLabel;
        return `${dateLabel} ${String(start.getHours()).padStart(2, "0")}:${String(start.getMinutes()).padStart(2, "0")}`;
    }

    private isTaskComposerScheduleOverdue(): boolean {
        const start = this.taskComposerSchedule?.startDate ? new Date(this.taskComposerSchedule.startDate) : null;
        if (!start || Number.isNaN(start.getTime())) return false;
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        start.setHours(0, 0, 0, 0);
        return start.getTime() < today.getTime();
    }

    private closeTaskComposer(restoreSearch: boolean) {
        this.removeTaskComposerOutsidePointerHandler();
        this.isTaskComposerOpen = false;
        this.taskComposerTitle = "";
        this.taskComposerProjectId = "inbox";
        this.taskComposerSchedule = null;
        this.isTaskComposerSubmitting = false;
        this.searchQuery = restoreSearch ? this.taskComposerPreviousSearchQuery : "";
        this.taskComposerPreviousSearchQuery = "";
        this.renderTaskList({ preserveSearch: true });
    }

    private openTaskComposer(searchQuery: string) {
        this.removeTaskComposerOutsidePointerHandler();
        this.taskComposerPreviousSearchQuery = searchQuery;
        this.taskComposerTitle = searchQuery;
        this.taskComposerProjectId = "inbox";
        this.taskComposerSchedule = this.createDefaultTaskComposerSchedule();
        this.isTaskComposerOpen = true;
        this.searchQuery = "";
        this.renderTaskList({ preserveSearch: true });
    }

    private bindTaskComposerOutsidePointerHandler(scope: HTMLElement) {
        this.removeTaskComposerOutsidePointerHandler();
        window.setTimeout(() => {
            if (!this.isTaskComposerOpen || !scope.isConnected) return;
            const handler = (event: PointerEvent) => {
                const target = event.target as HTMLElement | null;
                if (!target || scope.contains(target) || target.closest(".dida-schedule-popup-layer, .dida-compact-repeat-overlay, .menu")) return;
                this.closeTaskComposer(true);
            };
            this.taskComposerOutsidePointerHandler = handler;
            document.addEventListener("pointerdown", handler, true);
        }, 0);
    }

    private removeTaskComposerOutsidePointerHandler() {
        if (!this.taskComposerOutsidePointerHandler) return;
        document.removeEventListener("pointerdown", this.taskComposerOutsidePointerHandler, true);
        this.taskComposerOutsidePointerHandler = null;
    }

    extractDateValue(value?: string) {
        if (!value) return "";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "";
        return this.formatDateOnly(date);
    }

    openCompletedDatePicker(kind: "start" | "end", trigger: HTMLElement) {
        const currentValue = kind === "start" ? this.completedTasksQuery.startDate : this.completedTasksQuery.endDate;
        new DatePickerModal(
            this.app,
            currentValue || null,
            (date) => {
                if (!date) return;
                const dateOnly = this.formatDateOnly(date);
                this.completedTasksQuery = {
                    ...this.completedTasksQuery,
                    [kind === "start" ? "startDate" : "endDate"]: this.plugin.formatDidaDateTime(
                        new Date(`${dateOnly}T${kind === "start" ? "00:00:00" : "23:59:59.999"}`)
                    )
                };
                this.renderTaskList({ preserveSearch: true });
            },
            trigger,
            this.plugin,
            undefined,
            { dateOnly: true }
        ).open();
    }

    async refreshCompletedTasksInline() {
        this.completedTasksLoading = true;
        this.completedTasksError = "";
        this.renderTaskList({ preserveSearch: true });
        try {
            await this.plugin.fetchCompletedTasks(this.completedTasksQuery);
        } catch (error: any) {
            this.completedTasksError = error?.message || this.t("completed.fetchFailed");
        } finally {
            this.completedTasksLoading = false;
            this.renderTaskList({ preserveSearch: true });
        }
    }

    buildCompletedTaskQueryFromDateFilter(filter: "last7" | "last30" | "last90" = this.completedDateFilter) {
        const end = new Date();
        const start = new Date(end);
        const days = filter === "last90" ? 89 : filter === "last30" ? 29 : 6;
        start.setDate(end.getDate() - days);
        start.setHours(0, 0, 0, 0);
        end.setHours(23, 59, 59, 999);
        return {
            startDate: this.plugin.formatDidaDateTime(start),
            endDate: this.plugin.formatDidaDateTime(end)
        };
    }

    hasCompletedTasksCache(query: CompletedTasksQuery = this.completedTasksQuery) {
        return this.plugin.hasCompletedTasksCache(query);
    }

    toggleCompletedTaskDetails(taskItem: HTMLElement, task: DidaTask) {
        document.querySelectorAll(".dida-task-details").forEach((el) => {
            if (!taskItem.contains(el)) el.remove();
        });

        const existing = taskItem.querySelector(".dida-task-details");
        if (existing) {
            existing.remove();
            if (this.lastOpenTaskItem === taskItem) this.lastOpenTaskItem = null;
            return;
        }

        if (this.lastOpenTaskItem && this.lastOpenTaskItem !== taskItem && this.lastOpenTaskItem.hasAttribute("draggable")) {
            this.lastOpenTaskItem.setAttribute("draggable", "true");
        }
        this.lastOpenTaskItem = taskItem;

        const details = taskItem.createDiv("dida-task-details dida-completed-task-details");
        const fields = [
            {
                label: this.t("taskView.details.completedAt"),
                value: task.completedTime ? this.extractDateValue(String(task.completedTime)) : this.t("taskView.notRecorded")
            },
            {
                label: this.t("taskView.details.plannedAt"),
                value: task.dueDate ? this.extractDateValue(String(task.dueDate)) : this.t("taskView.notSet")
            },
            {
                label: this.t("taskView.details.project"),
                value: task.projectName
                    ? this.plugin.getProjectDisplayName(task.projectName)
                    : (task.projectId === "inbox"
                        ? this.plugin.getProjectDisplayName(INBOX_PROJECT_NAME)
                        : (task.projectId ? String(task.projectId) : this.t("taskView.notRecorded")))
            }
        ];

        fields.forEach((field) => {
            const row = details.createDiv("dida-completed-task-detail-row");
            row.createEl("span", {
                cls: "dida-completed-task-detail-label",
                text: field.label
            });
            row.createEl("span", {
                cls: "dida-completed-task-detail-value",
                text: field.value
            });
        });
    }

    renderTaskFilterBar(container: HTMLElement) {
        const filterBar = container.createDiv("dida-task-filter-bar");
        filterBar.toggleClass("is-task-composer-open", this.isTaskComposerOpen);
        const searchContainer = filterBar.createDiv("dida-task-list-search");
        const searchInputWrap = searchContainer.createDiv("dida-search-input-wrap");
        const searchInput = searchInputWrap.createEl("input", {
            type: "text",
            cls: "dida-search-input",
            placeholder: this.isTaskComposerOpen ? this.t("taskView.composerPlaceholder") : (this.taskStatusFilter === "completed" ? this.t("taskView.searchCompleted") : this.t("taskView.searchTasks"))
        });
        searchInput.value = this.isTaskComposerOpen ? this.taskComposerTitle : this.searchQuery;

        if (this.isTaskComposerOpen) {
            this.bindTaskComposerOutsidePointerHandler(searchContainer);
        }

        const clearBtn = searchInputWrap.createEl("button", {
            cls: "dida-search-clear-btn"
        });
        clearBtn.type = "button";
        clearBtn.title = this.isTaskComposerOpen ? this.t("taskView.cancelAdd") : this.t("taskView.clearFilters");
        clearBtn.setAttribute("aria-label", clearBtn.title);
        setIconElement(clearBtn, "x");
        clearBtn.setCssStyles({ display: "flex" });

        if (!this.isTaskComposerOpen) {
            const addBtn = searchInputWrap.createEl("button", { cls: "dida-search-add-btn" });
            addBtn.type = "button";
            addBtn.title = this.t("taskView.addTask");
            addBtn.setAttribute("aria-label", addBtn.title);
            setIconElement(addBtn, "plus");
            addBtn.onclick = (event) => {
                event.preventDefault();
                event.stopPropagation();
                this.openTaskComposer(searchInput.value);
            };

        }

        if (!this.isTaskComposerOpen) {
            let openedDateFilterFromPointer = false;
            const openDateFilterFromInput = () => {
                if (this.isTaskComposerOpen) return;
                this.openTaskDateFilterMenu(searchInput);
            };
            searchInput.addEventListener("pointerdown", (event) => {
                openedDateFilterFromPointer = true;
                event.stopPropagation();
                openDateFilterFromInput();
                setTimeout(() => {
                    openedDateFilterFromPointer = false;
                }, 0);
            });
            searchInput.addEventListener("click", (event) => {
                event.stopPropagation();
            });
            searchInput.addEventListener("focus", () => {
                if (openedDateFilterFromPointer) return;
                setTimeout(() => {
                    if (document.activeElement === searchInput) openDateFilterFromInput();
                }, 0);
            });
        }

        searchInput.addEventListener("compositionstart", () => {
            this.isComposing = true;
        });
        searchInput.addEventListener("compositionend", (e: any) => {
            this.isComposing = false;
            const val = e.target.value;
            if (this.isTaskComposerOpen) this.taskComposerTitle = val;
            else this.debouncedSearch(val);
        });
        searchInput.addEventListener("input", (e: any) => {
            const val = e.target.value;
            if (this.isTaskComposerOpen) {
                this.taskComposerTitle = val;
            } else if (!this.isComposing) {
                this.debouncedSearch(val);
            }
        });
        clearBtn.addEventListener("click", () => {
            if (this.isTaskComposerOpen) {
                this.closeTaskComposer(true);
                return;
            }
            this.searchQuery = "";
            searchInput.value = "";
            if (this.taskStatusFilter === "completed") {
                this.completedDateFilter = "last7";
                this.completedTasksQuery = this.buildCompletedTaskQueryFromDateFilter();
                this.renderTaskList({ preserveSearch: true });
                void this.refreshCompletedTasksInline();
                return;
            }
            this.dateFilter = null;
            this.renderTaskList({ preserveSearch: true });
        });

        if (this.isTaskComposerOpen) {
            const projects = this.plugin.getAvailableProjectConfigs().map(project => ({ id: project.id, name: project.name }));
            const availableProjects = projects.length > 0 ? projects : [{ id: "inbox", name: INBOX_PROJECT_NAME }];
            if (!availableProjects.some(project => project.id === this.taskComposerProjectId)) {
                this.taskComposerProjectId = availableProjects[0].id;
            }

            const composerActions = searchInputWrap.createDiv("dida-task-composer-actions");
            const projectBtn = composerActions.createEl("button", { cls: "dida-task-composer-project" });
            projectBtn.type = "button";
            const updateProjectButton = () => {
                const project = availableProjects.find(item => item.id === this.taskComposerProjectId) || availableProjects[0];
                projectBtn.setAttribute("aria-label", this.t("taskView.addToProjectLabel", { name: this.plugin.getProjectDisplayName(project.name) }));
                setIconElement(projectBtn, "list-plus");
            };
            updateProjectButton();
            projectBtn.onclick = (event) => {
                const menu = new Menu();
                menu.setUseNativeMenu(false);
                availableProjects.forEach(project => {
                    menu.addItem(item => item
                        .setTitle(this.plugin.getProjectDisplayName(project.name))
                        .setIcon(this.plugin.getProjectIconName(project.id, project.name))
                        .setChecked(project.id === this.taskComposerProjectId)
                        .onClick(() => {
                            this.taskComposerProjectId = project.id;
                            updateProjectButton();
                        }));
                });
                menu.showAtMouseEvent(event);
            };

            const dateBtn = composerActions.createEl("button", { cls: "dida-task-composer-date" });
            dateBtn.type = "button";
            composerActions.insertBefore(dateBtn, projectBtn);
            dateBtn.title = this.t("taskView.setDateAndTime");
            dateBtn.setAttribute("aria-label", dateBtn.title);
            setTextWithIcon(dateBtn, this.getTaskComposerScheduleLabel(), "calendar-days");
            dateBtn.toggleClass("is-overdue", this.isTaskComposerScheduleOverdue());
            dateBtn.onclick = () => {
                new DatePickerModal(
                    this.app,
                    this.taskComposerSchedule?.startDate || null,
                    async (date, isAllDay, endDate, repeatFlag) => {
                        this.taskComposerSchedule = {
                            startDate: date ? date.toISOString() : null,
                            dueDate: endDate ? endDate.toISOString() : (date ? date.toISOString() : null),
                            isAllDay,
                            repeatFlag: repeatFlag || null
                        };
                        setTextWithIcon(dateBtn, this.getTaskComposerScheduleLabel(), "calendar-days");
                        dateBtn.toggleClass("is-overdue", this.isTaskComposerScheduleOverdue());
                    },
                    dateBtn,
                    this.plugin,
                    null,
                    {
                        initialSchedule: this.taskComposerSchedule,
                        scopeElement: this.containerEl,
                        popupClass: "dida-sidebar-date-popup",
                        withOverlay: false
                    }
                ).open();
            };

            const submitTask = async () => {
                const title = this.taskComposerTitle.trim();
                if (!title) {
                    new Notice(this.t("modal.addTask.titleEmpty"));
                    searchInput.focus();
                    return;
                }
                if (this.isTaskComposerSubmitting) return;
                const project = availableProjects.find(item => item.id === this.taskComposerProjectId) || availableProjects[0];
                this.isTaskComposerSubmitting = true;
                submitBtn.disabled = true;
                try {
                    await this.plugin.addTask(title, project.name, project.id, true, null, this.taskComposerSchedule || this.createDefaultTaskComposerSchedule());
                    this.closeTaskComposer(false);
                } catch (error: any) {
                    this.isTaskComposerSubmitting = false;
                    submitBtn.disabled = false;
                    new Notice(error?.message || this.t("taskView.addTaskFailed"));
                }
            };

            const submitBtn = composerActions.createEl("button", { text: this.t("modal.addTask.primary"), cls: "dida-task-composer-submit mod-cta" });
            submitBtn.type = "button";
            submitBtn.onclick = () => void submitTask();
            searchInput.addEventListener("keydown", event => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    this.closeTaskComposer(true);
                } else if (event.key === "Enter" && !event.isComposing && !this.isComposing) {
                    event.preventDefault();
                    void submitTask();
                }
            });
            setTimeout(() => searchInput.focus(), 0);
        }

        const statusBtn = filterBar.createEl("button", {
            cls: this.taskStatusFilter === "completed" ? "dida-task-status-toggle is-completed" : "dida-task-status-toggle"
        });
        statusBtn.type = "button";
        statusBtn.title = this.taskStatusFilter === "completed" ? this.t("taskView.toggleToActive") : this.t("taskView.toggleToCompleted");
        setIconElement(statusBtn, this.taskStatusFilter === "completed" ? "check-check" : "circle");
        statusBtn.onclick = () => {
            const nextStatus = this.taskStatusFilter === "completed" ? "active" : "completed";
            this.taskStatusFilter = nextStatus;
            if (nextStatus === "completed") {
                if (!this.completedTasksQuery.startDate || !this.completedTasksQuery.endDate) {
                    this.completedTasksQuery = this.buildCompletedTaskQueryFromDateFilter();
                }
                this.renderTaskList({ preserveSearch: true });
                if (!this.hasCompletedTasksCache(this.completedTasksQuery)) {
                    void this.refreshCompletedTasksInline();
                }
                return;
            }
            this.renderTaskList({ preserveSearch: true });
        };
    }

    renderCompletedTasksInline(container: HTMLElement) {
        if (this.completedTasksError) {
            container.createEl("p", { text: this.t("taskView.completedRefreshFailed", { message: this.completedTasksError }), cls: "dida-empty-state" });
        }
        if (this.completedTasksLoading) {
            container.createEl("p", { text: this.t("taskView.refreshingCompleted"), cls: "dida-empty-state" });
            return;
        }

        let tasks = this.plugin.getCompletedTasksFromCache(this.completedTasksQuery) as DidaTask[];
        tasks = tasks
            .slice()
            .sort((a, b) => {
                const left = new Date(a.completedTime || a.updatedAt || a.createdAt || 0 as any).getTime();
                const right = new Date(b.completedTime || b.updatedAt || b.createdAt || 0 as any).getTime();
                return right - left;
            });
        if (this.searchQuery && this.searchQuery.trim()) {
            const query = this.searchQuery.toLowerCase().trim();
            tasks = tasks.filter((task) => {
                const title = (task.title || "").toLowerCase();
                const content = (task.content || task.desc || "").toLowerCase();
                const projectName = (task.projectName || "").toLowerCase();
                return title.includes(query) || content.includes(query) || projectName.includes(query);
            });
        }

        if (tasks.length === 0) {
            container.createEl("p", { text: this.t("taskView.noCompletedInRange"), cls: "dida-empty-state" });
            return;
        }

        const list = container.createDiv("dida-completed-inline-list");
        tasks.forEach((task) => {
            const item = list.createDiv("dida-task-item dida-completed-task-item");
            const mainRow = item.createDiv("dida-task-main-row");
            const leftContent = mainRow.createDiv("dida-task-left-content");
            const checkbox = leftContent.createEl("input", { type: "checkbox" });
            checkbox.checked = true;
            checkbox.title = this.t("taskView.restoreIncomplete");
            checkbox.onchange = async () => {
                checkbox.disabled = true;
                try {
                    await this.plugin.restoreCompletedTask(task);
                    this.renderTaskList({ preserveSearch: true });
                } catch (error: any) {
                    checkbox.checked = true;
                    checkbox.disabled = false;
                    new Notice(error?.message || this.t("completed.restoreFailed"));
                }
            };

            const titleEl = leftContent.createEl("span", {
                cls: "dida-task-completed dida-task-title-clickable"
            });
            this.renderTaskTitleContent(titleEl, task.title || this.t("common.untitledTask"));
            titleEl.onclick = () => this.toggleCompletedTaskDetails(item, task);
        });
    }

    resolveVisibleRootTask(task: DidaTask, taskByKey: Map<string, DidaTask>) {
        let current = task;
        const seen = new Set<string>();
        while (current.parentId) {
            const key = getDidaTaskTreeKey(current);
            if (key) {
                if (seen.has(key)) break;
                seen.add(key);
            }
            const parent = taskByKey.get(current.parentId);
            if (!parent || parent.status === 2) break;
            current = parent;
        }
        return current;
    }

    renderTaskTreeItem(
        container: HTMLElement,
        task: DidaTask,
        childrenByParentId: Map<string, DidaTask[]>,
        renderableTaskKeys: Set<string> | null = null,
        matchedTaskKeys: Set<string> | null = null,
        forceExpandedTaskKeys: Set<string> | null = null,
        depth: number = 0,
        ancestors: Set<string> = new Set()
    ) {
        const taskKey = getDidaTaskTreeKey(task);
        if (taskKey && renderableTaskKeys && !renderableTaskKeys.has(taskKey)) return;
        if (taskKey && ancestors.has(taskKey)) return;
        const nextAncestors = new Set(ancestors);
        if (taskKey) nextAncestors.add(taskKey);
        const children = (taskKey ? (childrenByParentId.get(taskKey) || []) : []).filter((child) => {
            const childKey = getDidaTaskTreeKey(child);
            return !renderableTaskKeys || (!!childKey && renderableTaskKeys.has(childKey));
        });

        const taskItem = container.createDiv("dida-task-item");
        taskItem.addClass("dida-task-tree-item");
        if (depth > 0) taskItem.addClass("dida-task-tree-child");
        taskItem.setAttribute("data-task-id", task.id);
        taskItem.setAttribute("data-task-depth", String(depth));
        const visualDepth = Math.min(depth, 8);
        taskItem.style.setProperty("--dida-task-depth", String(visualDepth));
        taskItem.style.paddingLeft = `${visualDepth * 18}px`;
        taskItem.setAttribute("draggable", "true");
        taskItem.addEventListener("dragstart", (e) => {
            e.stopPropagation();
            taskItem.classList.add("dragging");
            if (e.dataTransfer) {
                e.dataTransfer.effectAllowed = "copyMove";
                e.dataTransfer.setData("application/x-dida-task", task.id);
            }
        });
        taskItem.addEventListener("dragend", (e) => {
            e.stopPropagation();
            taskItem.classList.remove("dragging");
            taskItem.classList.remove("dida-task-drop-parent-target");
            document.querySelectorAll(".dida-project-header").forEach((h) => h.classList.remove("drag-over"));
            document.querySelectorAll(".dida-task-drop-parent-target").forEach((h) => h.classList.remove("dida-task-drop-parent-target"));
        });
        taskItem.addEventListener("dragover", (e) => {
            if (!e.dataTransfer?.types.includes("application/x-dida-task")) return;
            const draggedTaskId = e.dataTransfer.getData("application/x-dida-task");
            if (!draggedTaskId || draggedTaskId === task.id || draggedTaskId === task.didaId) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "move";
            taskItem.classList.add("dida-task-drop-parent-target");
        });
        taskItem.addEventListener("dragleave", (e) => {
            e.stopPropagation();
            if (e.target === taskItem || !taskItem.contains(e.relatedTarget as Node | null)) {
                taskItem.classList.remove("dida-task-drop-parent-target");
            }
        });
        taskItem.addEventListener("drop", async (e) => {
            const draggedTaskId = e.dataTransfer?.getData("application/x-dida-task");
            if (!draggedTaskId) return;
            e.preventDefault();
            e.stopPropagation();
            taskItem.classList.remove("dida-task-drop-parent-target");
            const draggedTask = (this.plugin.settings.tasks || []).find((item) => item.id === draggedTaskId || item.didaId === draggedTaskId);
            if (!draggedTask) return;
            try {
                await this.plugin.reparentTask(draggedTask, task);
                new Notice(this.t("taskView.setAsSubtaskOf", { title: task.title || this.t("taskView.targetTask") }));
            } catch (error: any) {
                new Notice(error?.message || this.t("taskView.subtaskSetFailed"));
            }
        });

        const mainRow = taskItem.createDiv("dida-task-main-row");
        const leftContent = mainRow.createDiv("dida-task-left-content");
        const rightButtons = mainRow.createDiv("dida-task-right-buttons");

        const checkbox = leftContent.createEl("input", { type: "checkbox" });
        checkbox.checked = task.status === 2;
        this.applyPriorityClass(checkbox, task.priority || 0);
        checkbox.onchange = debounce(() => {
            const idx = this.resolveTaskOriginalIndex(task);
            if (idx === -1) {
                new Notice(this.t("taskView.notFoundToggle"));
                return;
            }
            this.toggleTask(idx);
        }, 200);

        const titleSpan = leftContent.createEl("span", {
            cls: task.status === 2 ? "dida-task-completed dida-task-title-clickable" : "dida-task-title dida-task-title-clickable"
        });
        this.renderTaskTitleContent(titleSpan, task.title || "");
        titleSpan.onclick = () => this.toggleTaskDetails(taskItem, task);

        this.updateTaskRowRepeatRule(taskItem, task);
        this._enableTaskDragToMarkdown(taskItem, task);

        let reminderInfo = "";
        try {
            if (task.isAllDay) {
                if (!this.plugin.settings.hideAllDayTimeRange) {
                    reminderInfo = this.t("schedule.allDay");
                }
            } else {
                const hasStartDate = !!task.startDate;
                const hasDueDate = !!task.dueDate;
                if (hasStartDate || hasDueDate) {
                    let startStr = "";
                    let dueStr = "";
                    if (hasStartDate) {
                        const d = new Date(task.startDate);
                        startStr = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
                    }
                    if (hasDueDate) {
                        const d = new Date(task.dueDate);
                        dueStr = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
                    }
                    if (startStr && dueStr) reminderInfo = startStr + "～" + dueStr;
                    else if (startStr) reminderInfo = startStr;
                    else if (dueStr) reminderInfo = dueStr;
                }
            }
        } catch (e) {
            reminderInfo = "";
        }

        if (reminderInfo) {
            const reminderSpan = document.createElement("span");
            reminderSpan.className = "dida-task-reminder-inline";
            reminderSpan.addClass("dida-inline-flex-center");
            setTextWithIcon(reminderSpan, reminderInfo, "timer", { textFirst: true });
            const repeatDiv = taskItem.querySelector(".dida-task-repeat-rule");
            const timeMetaDiv = repeatDiv || document.createElement("div");
            if (!repeatDiv) {
                timeMetaDiv.className = "dida-task-repeat-rule";
                taskItem.appendChild(timeMetaDiv);
            }
            timeMetaDiv.appendChild(reminderSpan);
            // 时间提示的颜色跟随日期状态：过期红色、今天强调色，其余保持原来的蓝色
            const dateState = this.getTaskRowDateState(task);
            timeMetaDiv.classList.toggle("is-overdue", dateState === "overdue");
            timeMetaDiv.classList.toggle("is-today", dateState === "today");
        }

        this.updateTaskRowSubtaskCount(taskItem, task);
        this.updateTaskRowChildCount(taskItem, task);

        const dateSpan = rightButtons.createEl("span", { cls: "dida-task-due-date" });
        const rowDateValue = task.startDate || task.dueDate;
        if (rowDateValue) {
            try {
                dateSpan.textContent = this.formatTaskRowDateLabel(rowDateValue);
                const dateState = this.getTaskRowDateState(task);
                if (dateState === "overdue") dateSpan.classList.add("overdue");
                else if (dateState === "today") dateSpan.classList.add("today");
            } catch (e) {
                dateSpan.textContent = "";
            }
        } else {
            setIconElement(dateSpan, "calendar-x-2");
            dateSpan.classList.add("no-date");
        }

        dateSpan.addClass("dida-clickable-date");
        dateSpan.title = this.t("taskView.setStartTime");
        dateSpan.onclick = (e) => {
            e.stopPropagation();
            const idx = this.resolveTaskOriginalIndex(task);
            if (idx === -1) {
                new Notice(this.t("taskView.notFoundTime"));
                return;
            }
            new DatePickerModal(this.app, task.startDate || task.dueDate || null, async (date, isAllDay, endDate, repeatFlag) => {
                await this.updateTaskSchedule(idx, date, isAllDay, endDate, repeatFlag);
            }, e.currentTarget as HTMLElement, this.plugin, idx, { popupClass: "dida-sidebar-date-popup" }).open();
        };

        const deleteBtn = rightButtons.createEl("button", { cls: "dida-task-delete" });
        setIconElement(deleteBtn, "x");
        deleteBtn.onclick = (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (window.confirm(this.t("taskView.deleteConfirm"))) {
                const idx = this.resolveTaskOriginalIndex(task);
                if (idx === -1) {
                    new Notice(this.t("taskView.notFoundDelete"));
                    return;
                }
                this.deleteTask(idx);
            }
        };

        const syncStatusSpan = rightButtons.createEl("span", {
            cls: task.didaId ? "dida-sync-status synced" : "dida-sync-status unsynced"
        });
        if (task.syncPlacementPending) {
            syncStatusSpan.removeClass("synced", "unsynced");
            syncStatusSpan.addClass("pending");
            syncStatusSpan.title = this.t("taskView.placementSyncing");
            setIconElement(syncStatusSpan, "git-branch-plus");
        } else if (task.syncPlacementError) {
            syncStatusSpan.removeClass("synced", "unsynced");
            syncStatusSpan.addClass("error");
            syncStatusSpan.title = task.syncPlacementError;
            setIconElement(syncStatusSpan, "cloud-alert");
        } else {
            setIconElement(syncStatusSpan, task.didaId ? "cloud-check" : "cloud-alert");
        }

        if (matchedTaskKeys && taskKey && !matchedTaskKeys.has(taskKey)) {
            taskItem.addClass("dida-task-filter-context");
        }

        const collapsed = resolveDidaTaskCollapsedState(task, children.length, this.plugin.settings.childTaskCollapsedStates);
        const shouldExpandChildren = !collapsed || (!!taskKey && !!forceExpandedTaskKeys?.has(taskKey));
        if (!shouldExpandChildren) return;

        for (const child of children) {
            this.renderTaskTreeItem(container, child, childrenByParentId, renderableTaskKeys, matchedTaskKeys, forceExpandedTaskKeys, depth + 1, nextAncestors);
        }
    }

    async renderTaskList(options: { preserveSearch?: boolean } = {}) {
        this.monthPreviewObserver?.disconnect();
        this.monthPreviewObserver = undefined;
        const container = this.containerEl.children[1];
        let taskListContainer: HTMLElement;

        if (this.viewMode === "note" && !this.plugin.settings.enableDidaNoteSync) {
            this.viewMode = "task";
        }

        if (this.isPomodoroVisible && (Platform.isMobile || this.plugin.settings.showPomodoroEntry === false)) {
            await this.exitPomodoroPanel();
        }

        container.toggleClass(
            "dida-calendar-grid-layout",
            this.viewMode === "timeblock" && (this.calendarMode === "week" || this.calendarMode === "month")
        );

        if (this.isPomodoroVisible && options && options.preserveSearch) {
            options = {};
        }

        if (options && options.preserveSearch) {
            const existingList = container.querySelector(".dida-task-list") as HTMLElement;
            if (existingList && existingList.parentElement === container) {
                existingList.empty();
                taskListContainer = existingList;
            } else {
                container.empty();
                taskListContainer = container.createDiv("dida-task-list");
            }
        } else {
            container.empty();
            const header = container.createDiv("dida-task-header");
            const headerTitle = header.createEl("h3");
            setTextWithIcon(headerTitle, this.t("taskView.headerTitle"), "circle-check-big");
            const headerControls = header.createDiv("dida-task-header-controls");

            // View toggle button
            const viewToggleBtn = headerControls.createEl("button", {
                cls: "dida-timeline-btn dida-time-block-toggle-btn"
            });

            if (this.viewMode === "note") {
                setIconElement(viewToggleBtn, "list-checks");
                viewToggleBtn.title = this.t("taskView.switchToList");
            } else if (this.viewMode === "timeblock") {
                setIconElement(viewToggleBtn, "list-checks");
                viewToggleBtn.title = this.t("taskView.switchToList");
            } else {
                setIconElement(viewToggleBtn, "align-start-vertical");
                viewToggleBtn.title = this.t("taskView.switchToTimeBlock");
            }
            viewToggleBtn.onclick = async () => {
                if (this.isPomodoroVisible) {
                    await this.exitPomodoroPanel();
                } else if (this.viewMode === "note") {
                    this.viewMode = "task";
                    this.renderTaskList();
                } else {
                    this.toggleViewMode();
                }
            };

            if (this.plugin.settings.enableDidaNoteSync) {
                const noteSyncBtn = headerControls.createEl("button", {
                    cls: "dida-sync-btn dida-note-sync-btn"
                });
                setIconElement(noteSyncBtn, "notebook-tabs");
                noteSyncBtn.title = this.t("taskView.viewNotes");
                noteSyncBtn.onclick = async () => {
                    if (this.plugin.isPluginActivated) {
                        this.viewMode = "note";
                        await this.renderTaskList();
                    } else {
                        await this.checkPluginStatusAndNotify();
                    }
                };
            }

            // Sync button
            const syncBtn = headerControls.createEl("button", {
                cls: "dida-sync-btn"
            });
            setIconElement(syncBtn, "refresh-cw");
            const syncState = this.plugin.syncManager?.getSyncState?.();
            const syncing = this.plugin.isManualSyncing || syncState?.isRunning === true || this.plugin.syncManager?.isSyncing === true;
            syncBtn.classList.toggle("is-syncing", syncing);
            syncBtn.disabled = this.plugin.isManualSyncing;
            syncBtn.title = syncState?.queued
                ? this.t("taskView.queuedAfterSync")
                : syncing
                    ? this.t("taskView.syncingClickToQueue", { message: syncState?.message || this.t("taskView.syncing") })
                    : this.t("taskView.manualSync");
            syncBtn.onclick = async () => {
                if (this.plugin.isPluginActivated) {
                    await this.plugin.safeManualSync();
                } else {
                    await this.checkPluginStatusAndNotify();
                }
            };

            if (!Platform.isMobile && this.plugin.settings.showTimelineEntry !== false) {
                const timelineBtn = headerControls.createEl("button", {
                    cls: "dida-timeline-btn"
                });
                setIconElement(timelineBtn, "calendar-check");
                timelineBtn.title = this.t("taskView.openTimeline");
                timelineBtn.onclick = async () => {
                    if (this.isPomodoroVisible) {
                        await this.exitPomodoroPanel();
                    } else {
                        this.plugin.showTimelineView();
                    }
                };
            }

            if (!Platform.isMobile && this.plugin.settings.showPomodoroEntry !== false) {
                const pomodoroToggleBtn = headerControls.createEl("button", {
                    cls: "dida-timeline-btn dida-pomodoro-toggle-btn"
                });
                setIconElement(pomodoroToggleBtn, "circle-star");
                pomodoroToggleBtn.title = this.isPomodoroVisible ? this.t("taskView.pomodoroModeHint") : this.t("taskView.showPomodoro");
                pomodoroToggleBtn.disabled = this.isPomodoroVisible;
                if (this.isPomodoroVisible) {
                    pomodoroToggleBtn.classList.add("is-locked");
                } else {
                    pomodoroToggleBtn.addEventListener("click", async () => {
                        await this.togglePomodoroPanel();
                    });
                }
                this.pomodoroToggleBtn = pomodoroToggleBtn;
            } else {
                this.pomodoroToggleBtn = null;
            }

            this.pomodoroHostEl = container.createDiv("dida-pomodoro-host");
            this.renderPomodoroPanel();
            if (this.pomodoroToggleBtn) {
                this.pomodoroToggleBtn.classList.toggle("is-active", this.isPomodoroVisible);
            }
            if (this.isPomodoroVisible) {
                taskListContainer = container.createDiv("dida-task-list dida-pomodoro-only-view");
                return;
            }

            taskListContainer = container.createDiv("dida-task-list");
        }

        if (this.viewMode === "note") {
            this.renderDidaNoteSyncPanel(taskListContainer);
        } else if (this.viewMode === "timeblock") {
            this.renderTimeBlockView(taskListContainer);
        } else {
            this.renderTaskFilterBar(taskListContainer);
            if (this.taskStatusFilter === "completed") {
                this.renderCompletedTasksInline(taskListContainer);
                return;
            }

            // Task List View implementation
            try {
                if (typeof navigator !== "undefined" && navigator && navigator.onLine === false) {
                    taskListContainer.empty();
                    taskListContainer.createEl("p", {
                        text: this.t("taskView.offlineUnavailable"),
                        cls: "dida-empty-state"
                    });
                    return;
                }
            } catch (e) { }

            const tasks = (this.plugin.settings.tasks || [])
                .map((task, index) => task ? { ...task, originalIndex: index } : task)
                .filter((task) => task && this.plugin.isTaskListItem(task) && task.status !== 2);
            if (tasks.length === 0 && this.plugin.getProjectCatalog().length === 0) {
                taskListContainer.createEl("p", {
                    text: this.t("taskView.noTasks"),
                    cls: "dida-empty-state"
                });
            } else {
                const projectMap = new Map<string, any[]>();
                const projectInfoMap = new Map<string, any>();
                const projectOrder = this.plugin.settings.projectOrder || [];

                if (!this.dateFilter) {
                    this.plugin.getAvailableProjectConfigs().forEach((project) => {
                        if (!project || !project.name) return;
                        if (!this.plugin.settings.showArchivedProjects && project.isArchived) return;
                        if (!this.plugin.isProjectVisible(project.id, project.name)) return;
                        if (this.searchQuery && this.searchQuery.trim()) {
                            const query = this.searchQuery.toLowerCase().trim();
                            if (!project.name.toLowerCase().includes(query)) return;
                        }
                        if (!projectMap.has(project.name)) {
                            projectMap.set(project.name, []);
                            projectInfoMap.set(project.name, {
                                name: project.name,
                                id: project.id,
                                isArchived: project.isArchived === true,
                                isLocalOnly: project.isLocalOnly === true
                            }, this.t("common.untitledTask"));
                        }
                    });
                }

                const taskTreeIndex = buildDidaTaskTreeIndex(tasks as DidaTask[]);
                const taskByKey = new Map<string, DidaTask>();
                tasks.forEach((task) => {
                    task.content = typeof task.content === "string" ? task.content : (task.content || "");
                    for (const key of getDidaTaskTreeKeys(task as DidaTask)) taskByKey.set(key, task as DidaTask);
                });

                const matchedTasks: DidaTask[] = [];
                const canIncludeTaskInFilteredTree = (task: DidaTask) => {
                    if (!this.plugin.isTaskListItem(task)) return false;
                    const projectInfo = this.plugin.resolveTaskProjectInfo(task);
                    if (!this.plugin.settings.showArchivedProjects && projectInfo.isArchived) return false;
                    if (!this.plugin.isProjectVisible(projectInfo.id, projectInfo.name)) return false;
                    if (task.status === 2) return false;
                    return true;
                };

                const visibleRootKeys = new Set<string>();
                tasks.forEach((task) => {
                    const projectInfo = this.plugin.resolveTaskProjectInfo(task);
                    const projectName = projectInfo.name;
                    const projectId = projectInfo.id;
                    const isArchived = projectInfo.isArchived;
                    if (!this.plugin.settings.showArchivedProjects && isArchived) return;
                    if (!this.plugin.isProjectVisible(projectId, projectName)) return;
                    if (!this.taskMatchesCurrentFilters(task as DidaTask, projectName)) return;
                    matchedTasks.push(task as DidaTask);
                });

                const filterSets = buildDidaTaskFilterSets(tasks as DidaTask[], matchedTasks, canIncludeTaskInFilteredTree);
                const matchedTaskKeys = filterSets.matchedTaskKeys;
                const renderableTaskKeys = filterSets.renderableTaskKeys;
                const shouldForceExpandMatches = this.hasActiveTaskFilter();
                const forceExpandedTaskKeys = shouldForceExpandMatches ? renderableTaskKeys : null;

                matchedTasks.forEach((task) => {
                    const root = this.resolveVisibleRootTask(task as DidaTask, taskByKey);
                    const rootKey = getDidaTaskTreeKey(root);
                    if (!rootKey || visibleRootKeys.has(rootKey)) return;
                    if (!renderableTaskKeys.has(rootKey)) return;
                    visibleRootKeys.add(rootKey);

                    const rootProjectInfo = this.plugin.resolveTaskProjectInfo(root);
                    const rootProjectName = rootProjectInfo.name;
                    if (!projectMap.has(rootProjectName)) {
                        projectMap.set(rootProjectName, []);
                        projectInfoMap.set(rootProjectName, {
                            name: rootProjectName,
                            id: rootProjectInfo.id,
                            isArchived: rootProjectInfo.isArchived,
                            isLocalOnly: rootProjectInfo.isLocalOnly
                        });
                    }
                    projectMap.get(rootProjectName).push(root);
                });

                if (projectMap.size === 0) {
                    taskListContainer.createEl("p", {
                        text: this.t("taskView.noTasks"),
                        cls: "dida-empty-state"
                    });
                    return;
                }

                const sortedProjects = Array.from(projectMap.entries()).sort(([nameA, tasksA], [nameB, tasksB]) => {
                    return compareProjectGroups(
                        { name: nameA, taskCount: tasksA.length },
                        { name: nameB, taskCount: tasksB.length },
                        projectOrder
                    );
                });

                for (const [projectName, projectTasks] of sortedProjects) {
                    const projectInfo = projectInfoMap.get(projectName) || { name: projectName, id: "inbox" };
                    const projectHeader = taskListContainer.createDiv("dida-project-header");

                    const titleEl = projectHeader.createEl("h4", {
                        cls: projectInfo.isArchived ? "dida-project-title archived" : "dida-project-title"
                    });

                    const tasksInProject = tasks.filter(t => {
                        let pName = LOCAL_PROJECT_NAME;
                        if (t.projectName && t.projectId) {
                            pName = t.projectName;
                        } else if (t.projectId) {
                            pName = (t.projectId === "inbox" || t.projectId.includes("inbox")) ? INBOX_PROJECT_NAME : t.projectId;
                        } else if (t.projectName) {
                            pName = t.projectName;
                        }
                        return pName === projectName;
                    });

                    const rootTaskKeys = new Set(projectTasks.map(task => getDidaTaskTreeKey(task)).filter(Boolean) as string[]);
                    const visibleSubtaskCount = tasksInProject.filter((t) => {
                        const key = getDidaTaskTreeKey(t as DidaTask);
                        return !!key && matchedTaskKeys.has(key) && !!t.parentId && !rootTaskKeys.has(key);
                    }).length;
                    const displayProjectName = this.plugin.getProjectDisplayName(projectName);
                    const countText = visibleSubtaskCount > 0 ? `${displayProjectName} (${projectTasks.length}+${visibleSubtaskCount})` : `${displayProjectName} (${projectTasks.length})`;

                    // 项目名前面带上图标（收集箱用 inbox 图标，其他项目用各自配置/默认图标）
                    const projectIcon = titleEl.createSpan({ cls: "dida-project-title-icon" });
                    setIconElement(projectIcon, this.plugin.getProjectIconName(projectInfo.id, projectName));
                    titleEl.createEl("span", { text: countText });
                    if (projectInfo.isArchived) {
                        const archived = titleEl.createSpan({ cls: "dida-project-archived-icon" });
                        setIconElement(archived, "archive");
                    }
                    titleEl.onclick = () => this.toggleProjectCollapse(projectHeader, tasksContainer, projectName);
                    titleEl.addEventListener("contextmenu", (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        this.plugin.openProjectContextMenu(projectInfo, event);
                    });
                    titleEl.setAttribute("draggable", "true");
                    titleEl.setAttribute("data-project-name", projectName);

                    // Drag and drop for projects
                    titleEl.addEventListener("dragstart", (e) => {
                        e.stopPropagation();
                        projectHeader.classList.add("dragging");
                        if (e.dataTransfer) {
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("application/x-dida-project", projectName);
                        }
                    });

                    titleEl.addEventListener("dragend", (e) => {
                        e.stopPropagation();
                        projectHeader.classList.remove("dragging");
                        document.querySelectorAll(".dida-project-header").forEach(h => {
                            h.classList.remove("drag-over");
                        });
                    });

                    projectHeader.addEventListener("dragover", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                        const dragging = document.querySelector(".dragging");
                        if (dragging && dragging !== projectHeader) {
                            projectHeader.classList.add("drag-over");
                        }
                    });

                    projectHeader.addEventListener("dragleave", (e) => {
                        e.stopPropagation();
                        if (e.target === projectHeader) {
                            projectHeader.classList.remove("drag-over");
                        }
                    });

                    projectHeader.addEventListener("drop", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        projectHeader.classList.remove("drag-over");
                        if (e.dataTransfer) {
                            const draggedTaskId = e.dataTransfer.getData("application/x-dida-task");
                            if (draggedTaskId) {
                                const draggedTask = (this.plugin.settings.tasks || []).find((item) => item.id === draggedTaskId || item.didaId === draggedTaskId);
                                if (draggedTask) {
                                    void this.plugin.moveTaskToProject(draggedTask, projectInfo.id)
                                        .then(() => new Notice(this.t("taskView.taskMovedTo", { name: this.plugin.getProjectDisplayName(projectInfo.name) })))
                                        .catch((error: any) => new Notice(error?.message || this.t("taskView.moveFailed")));
                                }
                                return;
                            }
                            const draggedProject = e.dataTransfer.getData("application/x-dida-project") || e.dataTransfer.getData("text/plain");
                            if (draggedProject && draggedProject !== projectName) {
                                this.reorderProjects(draggedProject, projectName);
                            }
                        }
                    });

                    const tasksContainer = taskListContainer.createDiv("dida-project-tasks");

                    tasksContainer.addEventListener("dragover", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.dataTransfer?.types.includes("application/x-dida-task")) {
                            if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                            projectHeader.classList.add("drag-over");
                        }
                    });

                    tasksContainer.addEventListener("dragleave", (e) => {
                        e.stopPropagation();
                        if (e.target === tasksContainer) projectHeader.classList.remove("drag-over");
                    });

                    tasksContainer.addEventListener("drop", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        projectHeader.classList.remove("drag-over");
                        const draggedTaskId = e.dataTransfer?.getData("application/x-dida-task");
                        if (!draggedTaskId) return;
                        const draggedTask = (this.plugin.settings.tasks || []).find((item) => item.id === draggedTaskId || item.didaId === draggedTaskId);
                        if (!draggedTask) return;
                        void this.plugin.moveTaskToProject(draggedTask, projectInfo.id)
                            .then(() => new Notice(this.t("taskView.taskMovedTo", { name: this.plugin.getProjectDisplayName(projectInfo.name) })))
                            .catch((error: any) => new Notice(error?.message || this.t("taskView.moveFailed")));
                    });

                    if (!this.searchQuery && !this.dateFilter && this.plugin.settings.projectCollapsedStates[projectName]) {
                        tasksContainer.classList.add("collapsed");
                        projectHeader.classList.add("collapsed");
                    }

                    sortDidaTasksForTree(projectTasks as DidaTask[]).forEach(task => {
                        this.renderTaskTreeItem(tasksContainer, task, taskTreeIndex.childrenByParentId, renderableTaskKeys, matchedTaskKeys, forceExpandedTaskKeys);
                    });
                }
            }
        }
    }

    renderDidaNoteSyncPanel(container: Element) {
        const taskListContainer = container as HTMLElement;
        taskListContainer.empty();
        taskListContainer.addClass("dida-note-list-view");

        const displayRecords = this.plugin.settings.didaNoteSyncRecords || [];
        const lastRun = this.plugin.settings.didaNoteSyncLastRun;
        const conflicts = displayRecords.filter((record) => record.status === "conflict").length;
        const errors = displayRecords.filter((record) => record.status === "error").length;
        const missing = displayRecords.filter((record) => record.status === "missing" || record.remoteMissing).length;
        const issueCount = conflicts + errors + missing;
        const renderFooter = () => {
            const footer = taskListContainer.createDiv("dida-note-sync-footer");
            const summary = footer.createDiv("dida-note-sync-footer-summary");
            summary.createEl("span", { text: this.t("taskView.notesSyncedCount", { count: displayRecords.length }) });
            if (lastRun) {
                const updatedCount = this.getNoteSyncRunUpdatedCount(lastRun);
                const currentIssueCount = this.getNoteSyncRunIssueCount(lastRun);
                if (updatedCount > 0) summary.createEl("span", { text: this.t("taskView.notesUpdated", { count: updatedCount }), cls: "is-update" });
                if (currentIssueCount > 0) summary.createEl("span", { text: this.t("taskView.notesIssues", { count: currentIssueCount }), cls: "is-error" });
                if (updatedCount === 0 && currentIssueCount === 0) {
                    summary.createEl("span", { text: this.t("taskView.notesOk"), cls: "is-ok" });
                }
            } else if (issueCount > 0) {
                summary.createEl("span", { text: this.t("taskView.notesIssues", { count: issueCount }), cls: "is-error" });
            }
        };

        if (!this.plugin.settings.enableDidaNoteSync) {
            taskListContainer.createEl("p", {
                text: this.t("taskView.noteSyncDisabled"),
                cls: "dida-empty-state"
            });
            return;
        }

        if ((this.plugin.settings.didaNoteSyncProjectIds || []).length === 0) {
            const emptyText = displayRecords.length === 0
                ? this.t("taskView.noteSyncNoProjects")
                : this.t("taskView.noteSyncNoProjectsLocal");
            taskListContainer.createEl("p", {
                text: emptyText,
                cls: "dida-empty-state"
            });
            renderFooter();
            if (displayRecords.length === 0) return;
        }

        if (displayRecords.length === 0) {
            taskListContainer.createEl("p", {
                text: this.t("taskView.noSyncedNotes"),
                cls: "dida-empty-state"
            });
            renderFooter();
            return;
        }

        const groups = new Map<string, { projectId: string; projectName: string; records: typeof displayRecords }>();
        displayRecords
            .slice()
            .sort((a, b) => new Date(b.lastSyncedAt || 0).getTime() - new Date(a.lastSyncedAt || 0).getTime())
            .forEach((record) => {
                const display = this.plugin.getProjectDisplayInfo
                    ? this.plugin.getProjectDisplayInfo(record.projectId || "", record.projectName)
                    : { id: record.projectId || "unknown", name: record.projectName || record.projectId || this.t("taskView.unknownProject") };
                const projectId = display.id || "unknown";
                const projectName = display.name || (projectId === "unknown" ? this.t("taskView.unknownProject") : projectId);
                const displayProjectName = this.plugin.getProjectDisplayName
                    ? this.plugin.getProjectDisplayName(projectName)
                    : projectName;
                if (!groups.has(projectId)) groups.set(projectId, { projectId, projectName: displayProjectName, records: [] });
                groups.get(projectId)!.records.push(record);
            });

        Array.from(groups.values()).forEach((group) => {
            const projectHeader = taskListContainer.createDiv("dida-project-header");
            const titleEl = projectHeader.createEl("h4", { cls: "dida-project-title" });
            titleEl.createEl("span", { text: `${group.projectName} (${group.records.length})` });
            const list = taskListContainer.createDiv("dida-project-tasks");
            const collapseKey = `note:${group.projectId || group.projectName}`;
            const collapsed = this.plugin.settings.projectCollapsedStates?.[collapseKey] === true;
            projectHeader.classList.toggle("collapsed", collapsed);
            list.classList.toggle("collapsed", collapsed);
            titleEl.onclick = async () => {
                const nextCollapsed = !list.classList.contains("collapsed");
                list.classList.toggle("collapsed", nextCollapsed);
                projectHeader.classList.toggle("collapsed", nextCollapsed);
                this.plugin.settings.projectCollapsedStates = {
                    ...(this.plugin.settings.projectCollapsedStates || {}),
                    [collapseKey]: nextCollapsed
                };
                await this.plugin.saveSettings();
            };

            group.records.forEach((record) => {
                const file = record.path ? this.plugin.app.vault.getAbstractFileByPath(record.path) : null;
                const fileMissing = !file;
                const status = fileMissing ? "missing" : record.status;
                const item = list.createDiv("dida-task-item dida-note-sync-record");
                item.addClass(`is-${status}`);
                const mainRow = item.createDiv("dida-task-main-row");
                const leftContent = mainRow.createDiv("dida-task-left-content");
                const rightButtons = mainRow.createDiv("dida-task-right-buttons");

                const titleSpan = leftContent.createEl("span", { cls: "dida-task-title dida-task-title-clickable dida-note-sync-record-title" });
                titleSpan.setText(record.title || record.path);
                const metaText = this.getNoteRecordMeta(record, fileMissing);
                if (metaText) {
                    leftContent.createDiv({
                        cls: "dida-note-sync-record-meta",
                        text: metaText
                    });
                }

                const timeSpan = rightButtons.createEl("span", { cls: "dida-task-due-date" });
                timeSpan.textContent = this.formatNoteRecordTime(record.remoteModifiedTime || record.lastSyncedAt);

                const deleteBtn = rightButtons.createEl("button", {
                    cls: "dida-task-delete",
                    attr: {
                        title: this.t("taskView.removeSyncRecord"),
                        "aria-label": this.t("taskView.removeSyncRecordAria", { name: record.title || record.path || this.t("taskView.noteLabel") })
                    }
                });
                setIconElement(deleteBtn, "x");
                deleteBtn.onclick = async (event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    await this.handleNoteRecordDelete(record);
                };

                const syncStatusSpan = rightButtons.createEl("span", { cls: `dida-sync-status ${status}` });
                syncStatusSpan.title = fileMissing
                    ? this.t("taskView.status.localMdMissing")
                    : record.status === "missing" || record.remoteMissing
                        ? this.t("taskView.status.remoteNoteGone")
                        : record.status === "conflict"
                            ? this.t("taskView.status.manualMerge")
                            : record.status === "error"
                                ? (record.error || this.t("taskView.status.syncFailed"))
                                : this.t("taskView.status.synced");
                setIconElement(syncStatusSpan, status === "synced" ? "cloud-check" : "cloud-alert");

                item.onclick = async () => {
                    const currentFile = record.path ? this.plugin.app.vault.getAbstractFileByPath(record.path) : null;
                    if (currentFile) {
                        await this.plugin.app.workspace.getLeaf(false).openFile(currentFile as any);
                    } else {
                        new Notice(this.t("taskView.fileNotFound"));
                    }
                };
                item.addEventListener("contextmenu", (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    this.openNoteContextMenu(record, event);
                });
            });
        });
        renderFooter();
    }

    openNoteContextMenu(record: DidaNoteSyncRecord, event: MouseEvent) {
        const file = record.path ? this.plugin.app.vault.getAbstractFileByPath(record.path) : null;
        const hasDuplicateLocalFiles = this.isDuplicateLocalFileRecord(record);
        const menu = new Menu();
        menu.setUseNativeMenu(false);
        menu.addItem((item) => {
            item.setTitle(file ? this.t("taskView.openMarkdown") : this.t("taskView.localMdNotExists"))
                .setIcon("file-text")
                .setDisabled(!file)
                .onClick(async () => {
                    const currentFile = record.path ? this.plugin.app.vault.getAbstractFileByPath(record.path) : null;
                    if (!currentFile) {
                        new Notice(this.t("taskView.fileNotFound"));
                        return;
                    }
                    await this.plugin.app.workspace.getLeaf(false).openFile(currentFile as any);
                });
        });
        menu.addItem((item) => {
            item.setTitle(hasDuplicateLocalFiles ? this.t("taskView.duplicateFilesBlockOverwrite") : this.t("taskView.overwriteLocalWithRemote"))
                .setIcon("cloud-download")
                .setDisabled(hasDuplicateLocalFiles)
                .onClick(async () => {
                    await this.handleNoteRecordForcePull(record);
                });
        });
        menu.addItem((item) => {
            item.setTitle(
                hasDuplicateLocalFiles
                    ? this.t("taskView.duplicateFilesBlockUpload")
                    : file ? this.t("taskView.updateRemoteFromLocal") : this.t("taskView.localFileMissingNoUpload")
            )
                .setIcon("cloud-upload")
                .setDisabled(!file || hasDuplicateLocalFiles)
                .onClick(async () => {
                    await this.handleNoteRecordForcePush(record);
                });
        });
        menu.showAtMouseEvent(event);
    }

    formatNoteRecordTime(value: string | null | undefined) {
        if (!value) return "";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "";
        return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    }

    getNoteSyncRunIssueCount(lastRun: DidaNoteSyncRunState) {
        return lastRun.conflicts + lastRun.errors.length + lastRun.missing;
    }

    getNoteSyncRunUpdatedCount(lastRun: DidaNoteSyncRunState) {
        return lastRun.synced + lastRun.pushed;
    }

    getNoteRecordMeta(record: DidaNoteSyncRecord, fileMissing: boolean) {
        if (fileMissing) return this.t("taskView.status.localMdMissing");
        if (record.status === "conflict") return record.error || this.t("taskView.conflictHint");
        if (record.status === "missing" || record.remoteMissing) return record.error || this.t("taskView.status.remoteNoteGone");
        if (record.status === "error") return record.error || this.t("taskView.status.syncFailed");
        return "";
    }

    isDuplicateLocalFileRecord(record: DidaNoteSyncRecord) {
        return typeof record.error === "string" && record.error.includes(DUPLICATE_LOCAL_FILE_MARKER);
    }

    async handleNoteRecordDelete(record: DidaNoteSyncRecord) {
        if (!window.confirm(this.t("taskView.confirmRemoveRecord", { name: record.title || record.path }))) return;
        const deleted = await this.plugin.noteSyncManager.deleteLocalRecord(record.didaId);
        if (deleted) {
            new Notice(this.t("taskView.recordRemoved"));
            this.renderTaskList();
        }
    }

    async handleNoteRecordForcePull(record: DidaNoteSyncRecord) {
        if (!window.confirm(this.t("taskView.confirmPull", { name: record.title || record.path }))) return;
        try {
            const pulled = await this.plugin.noteSyncManager.forcePullRecord(record.didaId);
            new Notice(pulled ? this.t("taskView.pulledFromCloud") : this.t("taskView.remoteMissingMarked"));
            this.renderTaskList();
        } catch (error: any) {
            new Notice(error?.message || this.t("taskView.pullFailed"));
        }
    }

    async handleNoteRecordForcePush(record: DidaNoteSyncRecord) {
        if (!window.confirm(this.t("taskView.confirmPush", { name: record.title || record.path }))) return;
        try {
            await this.plugin.noteSyncManager.forcePushRecord(record.didaId);
            new Notice(this.t("taskView.pushedToCloud"));
            this.renderTaskList();
        } catch (error: any) {
            new Notice(error?.message || this.t("taskView.pushFailed"));
        }
    }

    // ... methods to be continued or implemented ...
    // Note: Due to size, I will implement core methods here.
    // toggleViewMode, renderTimeBlockView, etc. will be needed.

    toggleViewMode() {
        this.viewMode = this.viewMode === "task" ? "timeblock" : "task";
        this.renderTaskList();
    }

    renderTimeBlockView(container: HTMLElement) {
        container.empty();
        container.addClass("dida-time-block-view");
        if (!this.selectedDate) this.selectedDate = getTimeGridDay(new Date(), this.plugin.settings.timeBlockStartHour || 0);
        this.calendarDisplayDate = new Date(this.selectedDate);
        this.renderCalendarToolbar(container);
        container.toggleClass("is-calendar-grid", this.calendarMode === "week" || this.calendarMode === "month");
        if (this.calendarMode === "week") {
            this.renderCalendarWeekView(container);
            return;
        }
        if (this.calendarMode === "month") {
            this.renderCalendarMonthView(container);
            return;
        }
        if (this.calendarMode === "year") {
            this.renderCalendarYearView(container);
            return;
        }
        this.renderTimeBlockDateSelector(container);
        this.renderTimeBlocks(container);
    }

    renderCalendarToolbar(container: HTMLElement) {
        const toolbar = container.createDiv("dida-calendar-toolbar");
        const modeGroup = toolbar.createDiv("dida-calendar-mode-group");
        const modes: { value: CalendarMode; label: string }[] = [
            { value: "day", label: this.t("taskView.calendarMode.day") },
            { value: "week", label: this.t("taskView.calendarMode.week") },
            { value: "month", label: this.t("taskView.calendarMode.month") },
            { value: "year", label: this.t("taskView.calendarMode.year") }
        ];

        modes.forEach((mode) => {
            const button = modeGroup.createEl("button", {
                text: mode.label,
                cls: "dida-calendar-mode-btn"
            });
            button.classList.toggle("is-active", this.calendarMode === mode.value);
            button.onclick = async () => {
                this.calendarMode = mode.value;
                this.plugin.settings.defaultCalendarMode = mode.value;
                await this.plugin.saveSettings();
                this.renderTaskList();
            };
        });

        const completedLabel = toolbar.createEl("label", {
            cls: "dida-calendar-completed-toggle"
        });
        const completedInput = completedLabel.createEl("input", { type: "checkbox" });
        completedInput.checked = this.showCompletedInCalendar;
        completedLabel.createEl("span", { text: this.t("taskView.showCompleted") });
        completedInput.onchange = async () => {
            this.showCompletedInCalendar = completedInput.checked;
            this.plugin.settings.defaultShowCompletedInCalendar = this.showCompletedInCalendar;
            await this.plugin.saveSettings();
            if (this.showCompletedInCalendar && (this.calendarMode === "week" || this.calendarMode === "month" || this.calendarMode === "year")) {
                this.calendarCompletedMonthKey = "";
                void this.ensureCalendarCompletedTasks();
            }
            this.renderTaskList();
        };
    }

    getCalendarCompletedRange() {
        if (this.calendarMode === "year") {
            const range = getCalendarYearRange(this.calendarDisplayDate);
            return {
                ...range,
                key: String(range.startDate.getFullYear())
            };
        }
        if (this.calendarMode === "week") {
            const range = getCalendarWeekRange(this.calendarDisplayDate);
            return {
                ...range,
                key: `week-${getCalendarDateKey(range.startDate)}`
            };
        }
        const range = getCalendarMonthRange(this.calendarDisplayDate);
        return {
            ...range,
            key: `${range.startDate.getFullYear()}-${String(range.startDate.getMonth() + 1).padStart(2, "0")}`
        };
    }

    hasCalendarCompletedCacheForRange(range: { startDate: Date; endDate: Date }) {
        return hasCalendarCompletedCacheForRange(
            range,
            this.plugin.settings.completedTaskCacheSegments
        );
    }

    shouldFetchCalendarCompletedTasks() {
        const range = this.getCalendarCompletedRange();

        const decision = getCalendarCompletedFetchDecision({
            showCompletedInCalendar: this.showCompletedInCalendar,
            calendarCompletedLoading: this.calendarCompletedLoading,
            accessToken: this.plugin.settings.accessToken,
            range,
            calendarCompletedRangeKey: this.calendarCompletedMonthKey,
            calendarCompletedError: this.calendarCompletedError,
            completedTaskCacheSegments: this.plugin.settings.completedTaskCacheSegments
        });

        if (decision.shouldMarkRangeKey) {
            this.calendarCompletedMonthKey = range.key;
        }

        return decision.shouldFetch;
    }

    async ensureCalendarCompletedTasks() {
        const range = this.getCalendarCompletedRange();
        if (!this.shouldFetchCalendarCompletedTasks()) return;

        this.calendarCompletedLoading = true;
        this.calendarCompletedError = "";
        this.renderTaskList();
        try {
            const { truncatedSegments } = await this.plugin.ensureCompletedTasksRangeCached({
                startDate: range.startDate,
                endDate: range.endDate
            });
            this.calendarCompletedMonthKey = range.key;
            if (truncatedSegments.length > 0) {
                new Notice(this.t("taskView.completedLimitReached"));
            }
        } catch (error) {
            this.calendarCompletedError = error instanceof Error ? error.message : this.t("taskView.completedRefreshFailedShort");
            new Notice(this.calendarCompletedError);
        } finally {
            this.calendarCompletedLoading = false;
            this.renderTaskList();
        }
    }

    renderTimeBlockDateSelector(container: HTMLElement) {
        const selector = container.createDiv("dida-time-block-date-selector");
        const current = new Date(this.selectedDate!);
        current.setHours(0, 0, 0, 0);

        // Calculate week number
        const onejan = new Date(current.getFullYear(), 0, 1);
        const weekNum = Math.ceil((((current.getTime() - onejan.getTime()) / 86400000) + onejan.getDay() + 1) / 7);

        const weekDays = this.getWeekdayHeaderLabels(true);

        const header = selector.createDiv("dida-time-block-month-header");
        const titleDiv = header.createDiv("dida-time-block-month-title");

        titleDiv.createEl("span", {
            text: formatMonthName(current.getMonth(), this.getLanguage()),
            cls: "dida-time-block-month-text"
        });

        titleDiv.createEl("span", {
            text: " " + current.getFullYear(),
            cls: "dida-time-block-year-text"
        });

        titleDiv.createEl("span", {
            text: " " + this.t("taskView.weekNumber", { number: weekNum }),
            cls: "dida-time-block-week-number-text"
        });

        const controls = header.createDiv("dida-time-block-month-controls");

        controls.createEl("button", {
            text: "‹",
            cls: "dida-timeline-nav-btn"
        }).onclick = () => {
            this.selectedDate!.setDate(this.selectedDate!.getDate() - 7);
            this.renderTaskList();
        };

        controls.createEl("button", {
            text: this.t("schedule.today"),
            cls: "dida-timeline-expand-btn"
        }).onclick = () => {
            this.selectedDate = getTimeGridDay(new Date(), this.plugin.settings.timeBlockStartHour || 0);
            this.renderTaskList();
        };

        controls.createEl("button", {
            text: "›",
            cls: "dida-timeline-nav-btn"
        }).onclick = () => {
            this.selectedDate!.setDate(this.selectedDate!.getDate() + 7);
            this.renderTaskList();
        };

        const weekContainer = selector.createDiv("dida-time-block-date-nav").createDiv("dida-time-block-week");

        // Calculate start of week (Monday)
        const day = current.getDay();
        const diff = current.getDate() - day + (day === 0 ? -6 : 1);
        const monday = new Date(current.setDate(diff));

        for (let i = 0; i < 7; i++) {
            const date = new Date(monday);
            date.setDate(monday.getDate() + i);

            const dayDiv = weekContainer.createDiv("dida-time-block-week-day");
            dayDiv.createDiv("dida-time-block-weekday").textContent = weekDays[i];
            dayDiv.createDiv("dida-time-block-date").textContent = String(date.getDate());

            const tasks = this.getTasksForTimeBlockDate(date);
            const totalTasks = tasks.length;

            if (totalTasks > 0) {
                const completedTasks = tasks.filter(t => t.status === 2 || (t.completedTime && String(t.completedTime).trim() !== ""));
                const incompleteTasks = tasks.filter(t => !completedTasks.includes(t));

                const taskCountDiv = dayDiv.createDiv("dida-timeline-task-count");
                const maxDots = 10;

                if (totalTasks > 10) {
                    taskCountDiv.createEl("span", {
                        text: "+" + totalTasks,
                        cls: "dida-timeline-task-more"
                    }).title = this.t("taskView.taskCountTitle", { count: totalTasks });
                } else {
                    const rows = Math.ceil(Math.min(totalTasks, maxDots) / 5);
                    let pendingCount = Math.min(incompleteTasks.length, maxDots);
                    let doneCount = Math.min(completedTasks.length, Math.max(0, maxDots - pendingCount));

                    for (let r = 0; r < rows; r++) {
                        const rowDiv = taskCountDiv.createDiv("dida-timeline-task-dots-row");
                        const start = r * 5;
                        const end = Math.min(start + 5, Math.min(totalTasks, maxDots));

                        for (let k = start; k < end; k++) {
                            let cls = "dida-timeline-task-dot";
                            if (pendingCount > 0) {
                                pendingCount--;
                            } else if (doneCount > 0) {
                                doneCount--;
                                cls += " dida-timeline-task-dot-completed";
                            }
                            rowDiv.createEl("span", { text: "•", cls: cls });
                        }
                    }
                    taskCountDiv.title = this.t("taskView.taskCountTitle", { count: totalTasks });
                }
            }

            if (date.getFullYear() === this.selectedDate!.getFullYear() &&
                date.getMonth() === this.selectedDate!.getMonth() &&
                date.getDate() === this.selectedDate!.getDate()) {
                dayDiv.addClass("is-selected");
            }

            dayDiv.onclick = () => {
                this.selectedDate = new Date(date);
                this.renderTaskList();
            };
        }
    }

    /** 当天时间段视图可见的候选任务（含子任务，未做折叠过滤）。 */
    private getTimeBlockDayCandidates(date: Date): DidaTask[] {
        const tasks = this.plugin.settings.tasks || [];
        const startHour = this.plugin.settings.timeBlockStartHour || 0;
        return tasks.filter(task => {
            if (!this.plugin.isTaskListItem(task)) return false;
            // 时间段视图遵循日历的“显示已完成任务”开关
            if (!this.showCompletedInCalendar && task.status === 2) return false;
            return taskBelongsToTimeGridDate(task, date, startHour);
        });
    }

    private findTimeBlockParentTask(task: DidaTask): DidaTask | null {
        const parentId = task.parentId;
        if (!parentId) return null;
        return (this.plugin.settings.tasks || []).find(candidate =>
            candidate.id === parentId || candidate.didaId === parentId
        ) || null;
    }

    /** 当天候选里属于 parent 的子任务，保持原数组顺序。 */
    private getTimeBlockChildTasks(task: DidaTask, candidates: DidaTask[]): DidaTask[] {
        const parentKeys = new Set(getDidaTaskTreeKeys(task));
        return candidates.filter(candidate =>
            candidate !== task && !!candidate.parentId && parentKeys.has(candidate.parentId)
        );
    }

    private isTimeBlockChildrenExpanded(task: DidaTask): boolean {
        const childTasks = this.getTaskChildTasks(task);
        if (childTasks.length === 0) return false;
        return !resolveDidaTaskCollapsedState(task, childTasks.length, this.plugin.settings.childTaskCollapsedStates);
    }

    /** 子任务是否作为顶层任务显示：没有父任务，或父任务不在当天。 */
    private isTimeBlockTopLevelTask(task: DidaTask, candidateIds: Set<string>): boolean {
        if (!task.parentId) return true;
        const parent = this.findTimeBlockParentTask(task);
        return !parent || !candidateIds.has(parent.id);
    }

    getTasksForTimeBlockDate(date: Date): any[] {
        const candidates = this.getTimeBlockDayCandidates(date);
        const candidateIds = new Set(candidates.map(task => task.id).filter((id): id is string => !!id));
        const ordered: DidaTask[] = [];
        const emitted = new Set<string>();
        const emitWithChildren = (task: DidaTask) => {
            if (task.id) {
                if (emitted.has(task.id)) return;
                emitted.add(task.id);
            }
            ordered.push(task);
            // 展开时子任务紧跟在父任务之后，避免散落到其他顶层任务之间
            if (!this.isTimeBlockChildrenExpanded(task)) return;
            this.getTimeBlockChildTasks(task, candidates).forEach(child => emitWithChildren(child));
        };

        candidates.filter(task => this.isTimeBlockTopLevelTask(task, candidateIds)).forEach(emitWithChildren);
        // 兜底：只剩父子关系成环等异常情况；父任务已显示但折叠的子任务不应在这里补回来
        candidates.forEach(task => {
            if (task.id && emitted.has(task.id)) return;
            const parent = task.parentId ? this.findTimeBlockParentTask(task) : null;
            if (parent && parent.id && emitted.has(parent.id)) return;
            if (task.id) emitted.add(task.id);
            ordered.push(task);
            if (this.isTimeBlockChildrenExpanded(task)) {
                this.getTimeBlockChildTasks(task, candidates).forEach(child => emitWithChildren(child));
            }
        });
        return ordered;
    }

    /** 时间段视图里的层级缩进（父任务 0，子任务递增，最多 4 级）。 */
    private getTimeBlockDepth(task: DidaTask): number {
        let depth = 0;
        let current: DidaTask | null = task;
        const seen = new Set<string>();
        while (current && current.parentId && depth < 8) {
            if (current.id) {
                if (seen.has(current.id)) break;
                seen.add(current.id);
            }
            const parent = this.findTimeBlockParentTask(current);
            if (!parent) break;
            depth += 1;
            current = parent;
        }
        return Math.min(depth, 4);
    }

    /**
     * 时间段视图里子任务紧跟在父任务后面，默认不再显示「↳ 父任务名」；
     * 只有父任务不在当天（子任务单独出现）时才需要这行标签。
     */
    private shouldShowTimeBlockParentLabel(task: DidaTask): boolean {
        if (!task.parentId) return false;
        const parent = this.findTimeBlockParentTask(task);
        if (!parent) return true;
        const dayTasks = this.selectedDate ? this.getTimeBlockDayCandidates(this.selectedDate) : [];
        return !dayTasks.some(candidate => candidate.id === parent.id);
    }

    private renderTimeBlockChildToggle(host: HTMLElement, task: DidaTask) {
        // 只统计当天能显示出来的子任务，避免“0/18 点开却是空的”
        const dayTasks = this.selectedDate ? this.getTimeBlockDayCandidates(this.selectedDate) : [];
        const childTasks = this.getTimeBlockChildTasks(task, dayTasks);
        if (childTasks.length === 0) return;
        const completedCount = childTasks.filter(child => child.status === 2).length;
        const collapsed = resolveDidaTaskCollapsedState(task, childTasks.length, this.plugin.settings.childTaskCollapsedStates);
        const control = host.createSpan({ cls: "dida-child-task-count dida-task-count-base dida-task-count-child dida-time-block-child-count" });
        this.renderChildCountControl(control, completedCount, childTasks.length, collapsed, true);
        control.title = collapsed ? this.t("taskView.expandSubtasks") : this.t("taskView.collapseSubtasks");
        control.setAttribute("aria-expanded", collapsed ? "false" : "true");
        control.onmousedown = (event) => event.stopPropagation();
        control.onclick = async (event) => {
            event.stopPropagation();
            event.preventDefault();
            await this.toggleTaskChildrenCollapsed(task);
        };
    }

    getCalendarTasksForRange(range = getCalendarMonthRange(this.calendarDisplayDate)) {
        const isVisible = (task: DidaTask) => {
            if (!this.plugin.isTaskListItem(task)) return false;
            const project = this.plugin.resolveTaskProjectInfo(task);
            return (this.plugin.settings.showArchivedProjects || !project.isArchived)
                && this.plugin.isProjectVisible(project.id, project.name);
        };
        const isInRange = (date: Date | null) => date !== null && date >= range.startDate && date <= range.endDate;
        const localTasks = (this.plugin.settings.tasks || [])
            .filter(isVisible);
        const pendingTasks = localTasks.filter((task) => task.status !== 2);
        const completedTasks = this.showCompletedInCalendar
            ? dedupeCalendarTasks([
                ...localTasks.filter((task) => task.status === 2),
                ...(this.plugin.settings.completedTasks || []).filter(isVisible)
            ])
            : [];

        return {
            pending: groupTopLevelCalendarTasksByDate(pendingTasks.filter(task => isInRange(getCalendarTaskDate(task)))),
            completed: groupTopLevelCalendarTasksByDate(completedTasks.filter(task =>
                isInRange(task.completedTime ? new Date(task.completedTime) : null)), true),
            childrenByParentId: buildDidaTaskTreeIndex([...pendingTasks, ...completedTasks]).childrenByParentId
        };
    }

    renderCalendarGridDay(
        cellEl: HTMLElement,
        date: Date,
        pendingTasks: DidaTask[],
        completedTasks: DidaTask[],
        childrenByParentId: Map<string, DidaTask[]>
    ) {
        const dateHeader = cellEl.createDiv("dida-calendar-cell-header");
        const dateButton = dateHeader.createEl("button", {
            text: String(date.getDate()),
            cls: "dida-calendar-cell-date"
        });
        dateButton.title = this.t("taskView.viewDay");
        dateButton.onclick = () => {
            this.selectedDate = new Date(date);
            this.calendarDisplayDate = new Date(date);
            this.calendarMode = "day";
            this.renderTaskList();
        };

        const addButton = dateHeader.createEl("button", {
            cls: "dida-calendar-cell-add",
            attr: { "aria-label": this.t("taskView.addTaskOnDate", { date: formatMonthDay(date, this.getLanguage()) }) }
        });
        setIconElement(addButton, "plus");
        addButton.onclick = (event) => {
            event.stopPropagation();
            this.selectedDate = new Date(date);
            this.showAddTaskModal(INBOX_PROJECT_NAME, "inbox", addButton, date);
        };

        const taskList = cellEl.createDiv("dida-calendar-cell-tasks");
        const entries: CalendarTaskEntry[] = [
            ...pendingTasks.map((task) => ({ task, completed: false })),
            ...completedTasks.map((task) => ({ task, completed: true }))
        ];
        if (this.calendarMode !== "month") {
            entries.forEach((entry) => this.renderCalendarTaskChip(taskList, entry, () =>
                this.openCalendarDayTasks(date, entries, childrenByParentId, entry.task)));
            return;
        }

        if (entries.length === 0) return;

        const more = taskList.createEl("button", {
            cls: "dida-calendar-task-more",
            attr: { "aria-haspopup": "dialog" }
        });
        more.hidden = true;
        more.onclick = () => this.openCalendarDayTasks(date, entries, childrenByParentId);

        const chips: HTMLElement[] = [];
        const dateLabel = formatMonthDay(date, this.getLanguage());
        return {
            taskList,
            resizePreview: (height: number) => {
                const style = getComputedStyle(taskList);
                const rowHeight = parseFloat(style.getPropertyValue("--dida-calendar-task-row-height"));
                const gap = parseFloat(style.rowGap);
                const slots = Math.floor((height + gap) / (rowHeight + gap));
                // Reserve a row for the overflow button only when the day does not fit.
                const visible = entries.length <= slots ? entries.length : Math.max(0, slots - 1);
                while (chips.length > visible) chips.pop()!.remove();
                while (chips.length < visible) {
                    const entry = entries[chips.length];
                    const chip = this.renderCalendarTaskChip(taskList, entry, () =>
                        this.openCalendarDayTasks(date, entries, childrenByParentId, entry.task));
                    taskList.insertBefore(chip, more);
                    chips.push(chip);
                }

                const remaining = entries.length - visible;
                more.hidden = remaining === 0;
                if (remaining > 0) {
                    const label = this.t("taskView.calendarMoreTasks", { count: remaining, date: dateLabel });
                    more.textContent = `+${remaining}`;
                    more.title = label;
                    more.setAttribute("aria-label", label);
                }
            }
        };
    }

    private openCalendarDayTasks(
        date: Date,
        entries: CalendarTaskEntry[],
        childrenByParentId: Map<string, DidaTask[]>,
        selectedTask?: DidaTask
    ) {
        const modal = new Modal(this.app);
        modal.setTitle(formatFullDate(date, this.getLanguage()));
        const list = modal.contentEl.createDiv("dida-calendar-day-task-list");
        let selectedButton: HTMLButtonElement | undefined;
        let expandedButton: HTMLButtonElement | undefined;

        const renderTask = (container: HTMLElement, { task, children }: DidaTaskTreeNode, completed: boolean) => {
            const item = container.createDiv("dida-calendar-day-task");
            const row = item.createDiv("dida-calendar-day-task-row");
            const heading = row.createDiv("dida-calendar-day-task-heading");
            const button = heading.createEl("button", {
                cls: "dida-calendar-day-task-button dida-task-main-row",
                title: this.getTaskPathLabel(task),
                attr: { "aria-expanded": "false" }
            });
            setIconElement(button.createSpan("dida-calendar-day-task-icon"), completed ? "circle-check" : "circle");
            button.createSpan({
                cls: completed ? "dida-task-completed" : "dida-task-title",
                text: task.title || this.t("common.untitledTask")
            });
            button.onclick = () => {
                expandedButton?.setAttribute("aria-expanded", "false");
                if (this.resolveTaskOriginalIndex(task) !== -1) {
                    this.toggleTaskDetails(row, task);
                } else {
                    this.toggleCompletedTaskDetails(row, task);
                }
                expandedButton = row.querySelector(".dida-task-details") ? button : undefined;
                expandedButton?.setAttribute("aria-expanded", "true");
            };
            if (task === selectedTask) selectedButton = button;

            if (children.length === 0) return;
            const toggle = heading.createEl("button", {
                cls: "dida-child-task-count dida-task-count-base dida-task-count-child dida-calendar-day-subtask-toggle"
            });
            const done = children.filter(child => child.task.status === 2).length;
            let childList: HTMLElement | undefined;
            const updateToggle = (collapsed: boolean) => {
                this.renderChildCountControl(toggle, done, children.length, collapsed, true);
                toggle.title = this.t(collapsed ? "taskView.expandSubtasks" : "taskView.collapseSubtasks");
                toggle.setAttribute("aria-label", `${toggle.title} · ${done}/${children.length}`);
                toggle.setAttribute("aria-expanded", String(!collapsed));
            };
            updateToggle(true);
            toggle.onclick = () => {
                if (!childList) {
                    const branch = item.createDiv("dida-calendar-day-subtasks");
                    children.forEach(child => renderTask(branch, child, child.task.status === 2));
                    childList = branch;
                } else {
                    if (!childList.hidden && expandedButton && childList.contains(expandedButton)) expandedButton.click();
                    childList.hidden = !childList.hidden;
                }
                updateToggle(childList.hidden);
            };
        };

        for (const { task, completed } of entries) {
            renderTask(list, buildDidaTaskTreeNode(task, childrenByParentId), completed);
        }

        modal.open();
        selectedButton?.click();
    }

    renderCalendarWeekView(container: HTMLElement) {
        const weekContainer = container.createDiv("dida-calendar-week-view");
        const range = getCalendarWeekRange(this.calendarDisplayDate);
        if (this.shouldFetchCalendarCompletedTasks()) {
            void this.ensureCalendarCompletedTasks();
        }

        const header = weekContainer.createDiv("dida-calendar-month-header");
        const title = header.createDiv("dida-calendar-month-title");
        title.textContent = range.startDate.getMonth() === range.endDate.getMonth()
            ? this.getWeekRangeTitle(range.startDate, range.endDate, true)
            : this.getWeekRangeTitle(range.startDate, range.endDate, false);

        const controls = header.createDiv("dida-calendar-month-controls");
        controls.createEl("button", { text: "‹", cls: "dida-timeline-nav-btn" }).onclick = () => {
            const previousWeek = new Date(this.calendarDisplayDate);
            previousWeek.setDate(previousWeek.getDate() - 7);
            this.selectedDate = previousWeek;
            this.calendarDisplayDate = new Date(previousWeek);
            this.renderTaskList();
        };
        controls.createEl("button", { text: this.t("schedule.today"), cls: "dida-timeline-expand-btn" }).onclick = () => {
            this.selectedDate = getTimeGridDay(new Date(), this.plugin.settings.timeBlockStartHour || 0);
            this.calendarDisplayDate = new Date(this.selectedDate);
            this.renderTaskList();
        };
        controls.createEl("button", { text: "›", cls: "dida-timeline-nav-btn" }).onclick = () => {
            const nextWeek = new Date(this.calendarDisplayDate);
            nextWeek.setDate(nextWeek.getDate() + 7);
            this.selectedDate = nextWeek;
            this.calendarDisplayDate = new Date(nextWeek);
            this.renderTaskList();
        };

        if (this.calendarCompletedLoading) {
            weekContainer.createDiv("dida-calendar-status").textContent = this.t("taskView.refreshingCompleted");
        } else if (this.calendarCompletedError) {
            weekContainer.createDiv("dida-calendar-status dida-calendar-status-error").textContent = this.t("taskView.completedNotRefreshed", { message: this.calendarCompletedError });
        }

        const weekdayRow = weekContainer.createDiv("dida-calendar-weekday-row");
        this.getWeekdayHeaderLabels(true).forEach((day) => {
            weekdayRow.createDiv("dida-calendar-weekday-cell").textContent = day;
        });

        const grouped = this.getCalendarTasksForRange(range);
        const todayKey = getCalendarDateKey(new Date());
        const selectedKey = this.selectedDate ? getCalendarDateKey(this.selectedDate) : "";
        const grid = weekContainer.createDiv("dida-calendar-week-grid");
        for (let index = 0; index < 7; index++) {
            const date = new Date(range.startDate);
            date.setDate(date.getDate() + index);
            const key = getCalendarDateKey(date);
            const cellEl = grid.createDiv("dida-calendar-month-cell dida-calendar-week-cell");
            if (key === todayKey) cellEl.addClass("is-today");
            if (key === selectedKey) cellEl.addClass("is-selected");
            this.renderCalendarGridDay(
                cellEl,
                date,
                grouped.pending.get(key) || [],
                grouped.completed.get(key) || [],
                grouped.childrenByParentId
            );
        }
    }

    renderCalendarMonthView(container: HTMLElement) {
        const monthContainer = container.createDiv("dida-calendar-month-view");
        const range = getCalendarMonthRange(this.calendarDisplayDate);
        if (this.shouldFetchCalendarCompletedTasks()) {
            void this.ensureCalendarCompletedTasks();
        }

        const header = monthContainer.createDiv("dida-calendar-month-header");
        const monthTitle = header.createDiv("dida-calendar-month-title");
        monthTitle.createEl("span", {
            text: formatMonthName(this.calendarDisplayDate.getMonth(), this.getLanguage()),
            cls: "dida-time-block-month-text"
        });
        monthTitle.createEl("span", {
            text: ` ${this.calendarDisplayDate.getFullYear()}`,
            cls: "dida-time-block-year-text"
        });
        const controls = header.createDiv("dida-calendar-month-controls");
        controls.createEl("button", { text: "‹", cls: "dida-timeline-nav-btn" }).onclick = () => {
            this.calendarDisplayDate = new Date(this.calendarDisplayDate.getFullYear(), this.calendarDisplayDate.getMonth() - 1, 1);
            this.selectedDate = new Date(this.calendarDisplayDate);
            this.renderTaskList();
        };
        controls.createEl("button", { text: this.t("schedule.today"), cls: "dida-timeline-expand-btn" }).onclick = () => {
            this.selectedDate = getTimeGridDay(new Date(), this.plugin.settings.timeBlockStartHour || 0);
            this.calendarDisplayDate = new Date(this.selectedDate);
            this.renderTaskList();
        };
        controls.createEl("button", { text: "›", cls: "dida-timeline-nav-btn" }).onclick = () => {
            this.calendarDisplayDate = new Date(this.calendarDisplayDate.getFullYear(), this.calendarDisplayDate.getMonth() + 1, 1);
            this.selectedDate = new Date(this.calendarDisplayDate);
            this.renderTaskList();
        };

        if (this.calendarCompletedLoading) {
            monthContainer.createDiv("dida-calendar-status").textContent = this.t("taskView.refreshingCompleted");
        } else if (this.calendarCompletedError) {
            monthContainer.createDiv("dida-calendar-status dida-calendar-status-error").textContent = this.t("taskView.completedNotRefreshed", { message: this.calendarCompletedError });
        }

        const weekdays = this.getWeekdayHeaderLabels(true);
        const weekdayRow = monthContainer.createDiv("dida-calendar-weekday-row");
        weekdays.forEach((day) => weekdayRow.createDiv("dida-calendar-weekday-cell").textContent = day);

        const grid = monthContainer.createDiv("dida-calendar-month-grid");
        const grouped = this.getCalendarTasksForRange(range);
        const todayKey = getCalendarDateKey(new Date());
        const selectedKey = this.selectedDate ? getCalendarDateKey(this.selectedDate) : "";
        const cells = buildCalendarMonthGrid(this.calendarDisplayDate);
        grid.style.setProperty("--dida-calendar-row-count", String(cells.length / 7));
        const previews = new Map<Element, (height: number) => void>();
        const observer = new ResizeObserver((resized) => {
            for (const { target, contentRect } of resized) {
                previews.get(target)?.(contentRect.height);
            }
        });
        this.monthPreviewObserver = observer;

        cells.forEach((cell) => {
            const cellEl = grid.createDiv("dida-calendar-month-cell");
            if (!cell.inCurrentMonth) cellEl.addClass("is-outside-month");
            if (cell.key === todayKey) cellEl.addClass("is-today");
            if (cell.key === selectedKey) cellEl.addClass("is-selected");
            const preview = this.renderCalendarGridDay(
                cellEl,
                cell.date,
                grouped.pending.get(cell.key) || [],
                grouped.completed.get(cell.key) || [],
                grouped.childrenByParentId
            );
            if (preview) {
                previews.set(preview.taskList, preview.resizePreview);
                observer.observe(preview.taskList);
            }
        });
    }

    renderCalendarYearView(container: HTMLElement) {
        const yearContainer = container.createDiv("dida-calendar-year-view");
        const range = getCalendarYearRange(this.calendarDisplayDate);
        if (this.shouldFetchCalendarCompletedTasks()) {
            void this.ensureCalendarCompletedTasks();
        }

        const header = yearContainer.createDiv("dida-calendar-year-header");
        const yearTitle = header.createDiv("dida-calendar-year-title");
        yearTitle.createEl("span", {
            text: `${this.calendarDisplayDate.getFullYear()}`,
            cls: "dida-calendar-year-title-number"
        });
        yearTitle.createEl("span", {
            text: this.t("taskView.yearSuffix"),
            cls: "dida-calendar-year-title-suffix"
        });
        const controls = header.createDiv("dida-calendar-month-controls");
        controls.createEl("button", { text: "‹", cls: "dida-timeline-nav-btn" }).onclick = () => {
            this.calendarDisplayDate = new Date(this.calendarDisplayDate.getFullYear() - 1, 0, 1);
            this.selectedDate = new Date(this.calendarDisplayDate);
            this.renderTaskList();
        };
        controls.createEl("button", { text: this.t("schedule.today"), cls: "dida-timeline-expand-btn" }).onclick = () => {
            this.selectedDate = getTimeGridDay(new Date(), this.plugin.settings.timeBlockStartHour || 0);
            this.calendarDisplayDate = new Date(this.selectedDate);
            this.renderTaskList();
        };
        controls.createEl("button", { text: "›", cls: "dida-timeline-nav-btn" }).onclick = () => {
            this.calendarDisplayDate = new Date(this.calendarDisplayDate.getFullYear() + 1, 0, 1);
            this.selectedDate = new Date(this.calendarDisplayDate);
            this.renderTaskList();
        };

        if (this.calendarCompletedLoading) {
            yearContainer.createDiv("dida-calendar-status").textContent = this.t("taskView.refreshingCompleted");
        } else if (this.calendarCompletedError) {
            yearContainer.createDiv("dida-calendar-status dida-calendar-status-error").textContent = this.t("taskView.completedNotRefreshed", { message: this.calendarCompletedError });
        }

        const grouped = this.getCalendarTasksForRange(range);
        const todayKey = getCalendarDateKey(new Date());
        const selectedKey = this.selectedDate ? getCalendarDateKey(this.selectedDate) : "";
        const monthNames = Array.from({ length: 12 }, (_, monthIndex) => formatMonthName(monthIndex, this.getLanguage()));
        const weekdays = this.getWeekdayHeaderLabels(false);
        const monthsGrid = yearContainer.createDiv("dida-calendar-year-grid");

        for (let month = 0; month < 12; month++) {
            const monthDate = new Date(this.calendarDisplayDate.getFullYear(), month, 1);
            const monthEl = monthsGrid.createDiv("dida-calendar-year-month");
            const title = monthEl.createDiv("dida-calendar-year-month-title");
            title.textContent = monthNames[month];
            title.onclick = () => {
                this.calendarDisplayDate = new Date(monthDate);
                this.selectedDate = new Date(monthDate);
                this.calendarMode = "month";
                this.renderTaskList();
            };

            const weekdayRow = monthEl.createDiv("dida-calendar-year-weekdays");
            weekdays.forEach((day) => weekdayRow.createDiv("dida-calendar-year-weekday").textContent = day);

            const daysGrid = monthEl.createDiv("dida-calendar-year-days");
            buildCalendarMonthGrid(monthDate, "sunday").forEach((cell) => {
                const pendingCount = (grouped.pending.get(cell.key) || []).length;
                const completedCount = (grouped.completed.get(cell.key) || []).length;
                const dayEl = daysGrid.createDiv("dida-calendar-year-day");
                dayEl.textContent = String(cell.date.getDate());
                if (!cell.inCurrentMonth) dayEl.addClass("is-outside-month");
                if (cell.key === todayKey) dayEl.addClass("is-today");
                if (cell.key === selectedKey) dayEl.addClass("is-selected");
                const totalCount = pendingCount + completedCount;
                if (pendingCount > 0) dayEl.addClass("has-pending");
                if (completedCount > 0) dayEl.addClass("has-completed");
                if (totalCount > 0) {
                    dayEl.addClass(`heat-${Math.min(4, totalCount)}`);
                }
                if (totalCount > 0) {
                    dayEl.title = this.t("taskView.dayCompletionSummary", { pending: pendingCount, completed: completedCount });
                }
                dayEl.onclick = () => {
                    this.selectedDate = new Date(cell.date);
                    this.calendarDisplayDate = new Date(cell.date);
                    this.calendarMode = "day";
                    this.renderTaskList();
                };
            });
        }
    }

    private renderCalendarTaskChip(container: HTMLElement, { task, completed }: CalendarTaskEntry, openInDialog: () => void) {
        const chip = container.createEl("button", {
            cls: "dida-calendar-task-chip",
            attr: { "aria-haspopup": "dialog" }
        });
        if (completed) chip.addClass("is-completed");
        chip.setCssStyles({ backgroundColor: completed ? "" : this.getTaskColor(task) });
        chip.title = this.getTaskPathLabel(task);
        chip.textContent = task.title || this.t("common.untitledTask");
        chip.onclick = (event) => {
            event.stopPropagation();
            openInDialog();
        };
        return chip;
    }

    isAllDayTask(task: any): boolean {
        return isAllDayTimeGridTask(task);
    }

    renderTimeBlocks(container: HTMLElement) {
        const blockContainer = container.createDiv("dida-time-block-container");
        const tasks = this.getTasksForTimeBlockDate(this.selectedDate!);

        const allDayTasks = tasks.filter(t => this.isAllDayTask(t));
        const timeTasks = tasks.filter(t => !this.isAllDayTask(t));

        if (allDayTasks.length > 0) {
            this.renderAllDayBlocks(blockContainer, allDayTasks);
        }

        if (tasks.length === 0) {
            blockContainer.createDiv("dida-timeline-empty-state").createEl("p", { text: this.t("timeline.noTasksToday") });
        }

        this.renderTimeGrid(blockContainer, timeTasks);

    }

    renderAllDayBlocks(container: HTMLElement, tasks: any[]) {
        const section = container.createDiv("dida-time-block-all-day-section");
        const grid = section.createDiv("dida-time-block-all-day-grid");

        tasks.forEach(task => {
            const item = grid.createDiv("dida-time-block-item dida-time-block-all-day");
            item.setAttribute("data-task-id", task.id);
            item.setAttribute("draggable", "true");
            item.setCssStyles({ backgroundColor: this.getTaskColor(task) });
            const depth = this.getTimeBlockDepth(task);
            if (depth > 0) {
                item.classList.add("dida-time-block-subtask");
                item.setCssStyles({ marginLeft: `${18 * depth}px`, width: `calc(100% - ${18 * depth}px)` });
            }

            item.addEventListener("dragstart", (e) => {
                const target = e.target as HTMLElement;
                if (target && target.isContentEditable) {
                    e.preventDefault();
                    return;
                }
                if (e.dataTransfer) {
                    e.dataTransfer.setData("text/plain", task.id);
                    e.dataTransfer.effectAllowed = "move";
                }
                item.classList.add("dragging");
            });

            item.addEventListener("dragend", () => {
                item.classList.remove("dragging");
            });

            const checkbox = item.createEl("input", { type: "checkbox" });
            checkbox.checked = task.status === 2;
            const priorityClass = (task.priority || 0) === 5 ? "dida-priority-high" : (task.priority || 0) === 3 ? "dida-priority-medium" : (task.priority || 0) === 1 ? "dida-priority-low" : "";
            if (priorityClass) checkbox.classList.add(priorityClass);
            checkbox.onchange = async () => {
                const idx = this.resolveTaskOriginalIndex(task);
                if (idx !== -1) {
                    await this.plugin.toggleTask(idx);
                    this.renderTaskList();
                } else {
                    new Notice(this.t("taskView.notFoundToggle"));
                }
            };

            const titleStack = item.createDiv("dida-time-block-task-text");
            const titleSpan = titleStack.createEl("span", {
                cls: task.status === 2 ? "dida-task-completed" : "dida-task-title"
            });
            this.renderTaskTitleContent(titleSpan, task.title || "");
            const parentLabel = this.shouldShowTimeBlockParentLabel(task) ? this.getTaskParentLabel(task) : "";
            if (parentLabel) {
                titleStack.createEl("span", {
                    cls: "dida-time-block-parent-label",
                    text: `↳ ${parentLabel}`
                });
            }
            this.renderTimeBlockChildToggle(item, task);

            // Edit title logic
            titleSpan.contentEditable = "false";
            titleSpan.setCssStyles({ outline: "none", wordBreak: "break-word", cursor: "pointer" });

            let originalTitle = task.title;

            titleSpan.onclick = (e) => {
                e.stopPropagation();
                if (titleSpan.contentEditable !== "true") {
                    titleSpan.contentEditable = "true";
                    titleSpan.setCssStyles({ cursor: "text" });
                    titleSpan.focus();
                }
            };

            titleSpan.onfocus = () => { originalTitle = titleSpan.textContent; };
            titleSpan.onblur = async () => {
                titleSpan.contentEditable = "false";
                titleSpan.setCssStyles({ cursor: "pointer" });
                const newTitle = titleSpan.textContent?.trim();
                if (newTitle && newTitle !== originalTitle) {
                    const idx = this.plugin.settings.tasks.findIndex(t => task.didaId ? t.didaId === task.didaId : t.id === task.id);
                    if (idx !== -1) {
                        const t = this.plugin.settings.tasks[idx];
                        const oldTitle = t.title;
                        t.title = newTitle;
                        t.updatedAt = new Date().toISOString();
                        await this.plugin.saveSettings();
                        if (this.plugin.settings.accessToken && t.didaId) {
                            this.plugin.updateTaskInDidaList(t);
                        }
                        if (t.didaId) {
                            // Update native task title if linked
                            // this.plugin.updateNativeTaskTitle(t, oldTitle, newTitle); // Need to implement this in plugin or here
                        }
                        this.renderTaskList();
                    }
                } else {
                    titleSpan.textContent = originalTitle || "";
                }
            };

            titleSpan.onkeydown = (e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    titleSpan.blur();
                }
            };

            // Due Date
            const dateSpan = item.createEl("span", {
                cls: "dida-task-due-date"
            });
            dateSpan.setCssStyles({ marginLeft: "auto", marginRight: "10px" });

            if (task.startDate) {
                try {
                    const date = new Date(task.startDate);
                    const month = date.getMonth() + 1;
                    const day = date.getDate();
                    dateSpan.textContent = `${month}/${day}`;

                    const today = new Date();
                    today.setHours(0, 0, 0, 0);
                    date.setHours(0, 0, 0, 0);

                    if (date < today) dateSpan.classList.add("overdue");
                    else if (date.getTime() === today.getTime()) dateSpan.classList.add("today");
                } catch (e) {
                    dateSpan.textContent = "";
                }
            } else {
                setIconElement(dateSpan, "calendar-x-2");
                dateSpan.classList.add("no-date");
            }

            dateSpan.addClass("dida-clickable-date");
            dateSpan.title = this.t("taskView.setTime");
            dateSpan.onclick = (e) => {
                e.stopPropagation();
                const idx = this.plugin.settings.tasks.findIndex(t => task.didaId ? t.didaId === task.didaId : t.id === task.id);
                if (idx !== -1) {
                    const date = task.startDate || task.dueDate || this.selectedDate;
                    new DatePickerModal(this.app, date, async (d, isAllDay, endDate, repeatFlag) => {
                        await this.updateTaskSchedule(idx, d, isAllDay, endDate, repeatFlag);
                    }, e.currentTarget as HTMLElement, this.plugin, idx, { popupClass: "dida-sidebar-date-popup" }).open();
                }
            };

            const deleteBtn = item.createEl("button", { cls: "dida-task-delete" });
            setIconElement(deleteBtn, "x");
            deleteBtn.onclick = async (e) => {
                e.stopPropagation();
                e.preventDefault();
                if (confirm(this.t("taskView.deleteTaskConfirm", { title: task.title }))) {
                    const idx = this.plugin.settings.tasks.findIndex(t => task.didaId ? t.didaId === task.didaId : t.id === task.id);
                    if (idx !== -1) await this.plugin.deleteTask(idx);
                }
            };

            item.onclick = (e) => {
                if (e.target !== checkbox && e.target !== titleSpan && e.target !== deleteBtn && !deleteBtn.contains(e.target as Node)) {
                    e.stopPropagation();
                    const idx = this.plugin.settings.tasks.findIndex(t => task.didaId ? t.didaId === task.didaId : t.id === task.id);
                    if (idx !== -1) {
                        const date = task.startDate || task.dueDate || this.selectedDate;
                        new DatePickerModal(this.app, date, async (d, isAllDay, endDate, repeatFlag) => {
                            await this.updateTaskSchedule(idx, d, isAllDay, endDate, repeatFlag);
                        }, item, this.plugin, idx, { popupClass: "dida-sidebar-date-popup" }).open();
                    }
                }
            };
        });
    }

    calculateMinutesFromY(clientY: number, gridRect: DOMRect, startHour: number = 0): number {
        const topY = Math.max(gridRect.top, Math.min(gridRect.bottom, clientY));
        const relativeTop = topY - gridRect.top;
        const topPct = (relativeTop / gridRect.height) * 100;
        return gridStartMinutes((topPct / 100) * 1440, startHour);
    }

    async handleTaskTimeRescheduling(taskId: string, newStartDate: Date, newEndDate: Date) {
        const idx = this.plugin.settings.tasks.findIndex(t => t.id === taskId || t.didaId === taskId);
        if (idx === -1) return;

        const task = this.plugin.settings.tasks[idx];

        task.isAllDay = false;
        task.startDate = newStartDate.toISOString();
        task.dueDate = newEndDate.toISOString();
        task.updatedAt = new Date().toISOString();
        task.status = 0;

        await this.plugin.saveSettings();

        if (this.plugin.settings.accessToken && task.didaId) {
            this.plugin.updateTaskInDidaList(task).catch(console.error);
        }

        this.renderTaskList();
    }

    renderTimeGrid(container: HTMLElement, tasks: any[]) {
        const timeSection = container.createDiv("dida-time-block-time-section");
        const grid = timeSection.createDiv("dida-time-block-time-grid");
        const startHour = this.plugin.settings.timeBlockStartHour || 0;

        for (let i = 0; i < 24; i++) {
            const hour = (startHour + i) % 24;
            const hourDiv = grid.createDiv("dida-time-block-hour");
            hourDiv.createDiv("dida-time-block-hour-label").textContent = hour.toString().padStart(2, "0") + ":00";
            hourDiv.createDiv("dida-time-block-hour-line");
            for (let quarter = 1; quarter < 4; quarter++) {
                const line = hourDiv.createDiv("dida-time-block-quarter-line");
                line.setCssStyles({ top: `${quarter * 25}%` });
            }
        }

        // Current time line
        const now = new Date();
        const gridRange = getTimeGridRange(this.selectedDate!, startHour);

        if (now.getTime() >= gridRange.start.getTime() && now.getTime() < gridRange.end.getTime()) {
            const topPercent = ((now.getTime() - gridRange.start.getTime()) / (gridRange.end.getTime() - gridRange.start.getTime())) * 100;

            const line = grid.createDiv("dida-time-block-now-line");
            line.setCssStyles({ top: topPercent + "%" });
        }

        // Handle Drag and Drop for scheduling "All Day" tasks
        grid.addEventListener("dragover", (e) => {
            e.preventDefault(); // allow drop
            if (e.dataTransfer) {
                e.dataTransfer.dropEffect = "move";
            }
        });

        grid.addEventListener("drop", async (e) => {
            e.preventDefault();
            const taskId = e.dataTransfer?.getData("text/plain");
            if (!taskId) return;

            const rect = grid.getBoundingClientRect();
            const startMins = this.calculateMinutesFromY(e.clientY, rect, startHour);
            const endMins = startMins + 60; // Default 1 hour duration
            const sDate = dateAtMinutes(this.selectedDate!, startMins);
            const eDate = dateAtMinutes(this.selectedDate!, endMins);

            await this.handleTaskTimeRescheduling(taskId, sDate, eDate);
        });

        // Mouse events for creating tasks
        grid.addEventListener("mousedown", (e) => {
            if (e.button !== 0 || (e.target as HTMLElement).closest(".dida-time-block-task")) return;

            const rect = grid.getBoundingClientRect();
            const height = grid.offsetHeight;
            if (!height) return;

            const startY = e.clientY;
            const offsetX = 50; // Label width approx
            const gridLeft = rect.left + offsetX;
            const colWidth = (rect.right - gridLeft) / 2; // Assuming 2 columns max for simplicity or dynamic?
            // Source logic for columns: `n = e.clientX < i + (g.right - i) / 2 ? 0 : 1`
            // It splits grid into 2 columns for creation?

            const clickX = e.clientX;
            const column = clickX < gridLeft + (rect.width - offsetX) / 2 ? 0 : 1;

            let isDragging = false;
            let tempTask: HTMLElement | null = null;
            let timeLabel: HTMLElement | null = null;
            let titleInput: HTMLElement | null = null;

            const cleanup = () => {
                if (tempTask && tempTask.parentElement) tempTask.remove();
                tempTask = null;
                isDragging = false;
            };

            const createTask = async () => {
                if (isDragging && tempTask && titleInput) {
                    const title = titleInput.textContent?.trim();
                    if (title) {
                        const topPct = (tempTask.offsetTop / height) * 100;
                        const heightPct = (tempTask.offsetHeight / height) * 100;
                        const startMins = gridStartMinutes((topPct / 100) * 1440, startHour);
                        const durationMins = snapDuration((heightPct / 100) * 1440);
                        const endMins = Math.min(startHour * 60 + 1440, startMins + durationMins);

                        const sDate = dateAtMinutes(this.selectedDate!, startMins);
                        const eDate = dateAtMinutes(this.selectedDate!, endMins);

                        const newTask: DidaTask = {
                            id: Date.now().toString(),
                            title: title,
                            content: "",
                            desc: "",
                            completed: false,
                            status: 0,
                            didaId: null,
                            projectId: "inbox",
                            projectName: INBOX_PROJECT_NAME,
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString(),
                            items: [],
                            startDate: sDate.toISOString(),
                            dueDate: eDate.toISOString(),
                            isAllDay: false,
                            kind: "TEXT",
                            priority: 0,
                            sortOrder: 0,
                            timeZone: this.plugin.getUserTimeZone(),
                            isFloating: false
                        };

                        this.plugin.settings.tasks.push(newTask);
                        await this.plugin.saveSettings();
                        cleanup();
                        this.renderTaskList();
                        if (this.plugin.settings.accessToken) {
                            this.plugin.createTaskInDidaList(newTask).catch(console.error);
                        }
                    } else {
                        cleanup();
                    }
                } else {
                    cleanup();
                }
            };

            const onMouseMove = (moveE: MouseEvent) => {
                const stepHeight = height / (1440 / TIME_GRID_STEP_MINUTES);
                const snapY = (clientY: number) => rect.top + Math.round((clampMinutes(clientY - rect.top, 0, height)) / stepHeight) * stepHeight;
                const snappedStartY = snapY(startY);
                const currentY = snapY(moveE.clientY);
                const diff = currentY - startY;

                if (!isDragging && Math.abs(diff) > 5) {
                    isDragging = true;
                    tempTask = grid.createDiv("dida-time-block-task dida-time-block-temp");
                    tempTask.setCssStyles({ position: "absolute" });
                    // Column positioning
                    const effectiveWidth = rect.width - offsetX;
                    if (column === 0) {
                        tempTask.setCssStyles({ left: `${offsetX}px`, width: `calc(50% - ${offsetX / 2}px - 2.5px)` }); // Approx
                    } else {
                        tempTask.setCssStyles({ left: `calc(50% + ${offsetX / 2}px + 2.5px)`, width: `calc(50% - ${offsetX / 2}px - 2.5px)` });
                    }

                    const contentDiv = tempTask.createDiv("dida-time-block-task-content");
                    const cb = contentDiv.createEl("input", { type: "checkbox" });
                    cb.disabled = true;

                    timeLabel = contentDiv.createDiv("dida-time-block-task-time");
                    titleInput = contentDiv.createDiv("dida-time-block-task-title");
                    titleInput.contentEditable = "true";
                    titleInput.setCssStyles({ outline: "none" });
                }

                if (isDragging && tempTask) {
                    const topY = Math.max(rect.top, Math.min(rect.bottom, Math.min(snappedStartY, currentY)));
                    const bottomY = Math.max(rect.top, Math.min(rect.bottom, Math.max(snappedStartY, currentY)));
                    const h = Math.max(stepHeight, bottomY - topY);
                    const relativeTop = topY - rect.top;

                    const topPct = (relativeTop / height) * 100;
                    const heightPct = (h / height) * 100;

                    tempTask.setCssStyles({
                        top: topPct + "%",
                        height: heightPct + "%"
                    });

                    // Update time label
                    // ... calculation ...
                    if (timeLabel) {
                        const startMins = snapMinutes((topPct / 100) * 1440 + (startHour * 60));
                        const endMins = snapMinutes(((topPct + heightPct) / 100) * 1440 + (startHour * 60));
                        const sH = Math.floor(startMins / 60) % 24;
                        const sM = startMins % 60;
                        const eH = Math.floor(endMins / 60) % 24;
                        const eM = endMins % 60;
                        timeLabel.textContent = `${String(sH).padStart(2, '0')}:${String(sM).padStart(2, '0')} - ${String(eH).padStart(2, '0')}:${String(eM).padStart(2, '0')}`;
                    }
                }
            };

            const onMouseUp = () => {
                document.removeEventListener("mousemove", onMouseMove);
                document.removeEventListener("mouseup", onMouseUp);

                if (!isDragging || !tempTask || !titleInput) {
                    cleanup();
                    return;
                }

                const taskHeight = tempTask.offsetHeight;
                if (taskHeight < 10) { // Too small
                    cleanup();
                    return;
                }

                titleInput.focus();

                const onEnter = (kE: KeyboardEvent) => {
                    if (kE.key === "Enter") {
                        kE.preventDefault();
                        titleInput!.removeEventListener("keydown", onEnter);
                        titleInput!.removeEventListener("blur", onBlur);
                        createTask();
                    } else if (kE.key === "Escape") {
                        kE.preventDefault();
                        cleanup();
                    }
                };

                const onBlur = () => {
                    titleInput!.removeEventListener("keydown", onEnter);
                    titleInput!.removeEventListener("blur", onBlur);
                    createTask();
                };

                titleInput.addEventListener("keydown", onEnter);
                titleInput.addEventListener("blur", onBlur);
            };

            document.addEventListener("mousemove", onMouseMove);
            document.addEventListener("mouseup", onMouseUp);
        });

        // Render existing tasks
        this.assignColumnsToTasks(tasks).forEach(({ task, column }) => {
            this.renderTimeTaskBlock(grid, task, column);
        });
    }

    assignColumnsToTasks(tasks: any[]): { task: any, column: number }[] {
        const sorted = tasks.slice().sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());
        const result: { task: any, column: number }[] = [];
        const columns: any[][] = [[], []]; // 2 columns max

        sorted.forEach(task => {
            const start = new Date(task.startDate).getTime();
            const end = new Date(task.dueDate).getTime();

            let assigned = -1;
            for (let i = 0; i < 2; i++) {
                let collision = false;
                for (const t of columns[i]) {
                    const tStart = new Date(t.startDate).getTime();
                    const tEnd = new Date(t.dueDate).getTime();
                    if (start < tEnd && tStart < end) {
                        collision = true;
                        break;
                    }
                }
                if (!collision) {
                    assigned = i;
                    break;
                }
            }

            if (assigned !== -1) {
                columns[assigned].push(task);
                result.push({ task, column: assigned });
            } else {
                // Fallback to column 0 if both full
                result.push({ task, column: 0 });
            }
        });
        return result;
    }

    getTaskColor(task: any) {
        switch (Number(task.priority || 0)) {
            case 5:
                return "rgb(239 190 190)";
            case 3:
                return "rgb(246 226 156)";
            case 1:
                return "rgb(190 214 248)";
            default:
                return "rgb(226 226 226)";
        }
    }

    renderTimeTaskBlock(container: HTMLElement, task: any, column: number) {
        if (task.startDate && task.dueDate) {
            const start = new Date(task.startDate);
            const end = new Date(task.dueDate);
            const startHour = this.plugin.settings.timeBlockStartHour || 0;
            const startTotal = start.getHours() * 60 + start.getMinutes();
            const endTotal = end.getHours() * 60 + end.getMinutes();
            let relStart = 60 * (start.getHours() - startHour) + start.getMinutes();
            if (relStart < 0) relStart += 1440;
            const topPct = (relStart / 1440) * 100;
            let duration = endTotal - startTotal;
            if (duration < 0) duration += 1440;
            const heightPct = (duration / 1440) * 100;
            const block = container.createDiv("dida-time-block-task");
            block.setAttribute("data-task-id", task.id);
            block.setAttribute("data-column", column.toString());
            const subtaskDepth = this.getTimeBlockDepth(task);
            if (subtaskDepth > 0) {
                block.classList.add("dida-time-block-subtask");
            }
            block.setCssStyles({
                top: topPct + "%",
                height: heightPct + "%",
                backgroundColor: this.getTaskColor(task)
            });
            const subtaskIndent = 12 * subtaskDepth;
            block.setCssStyles({
                left: column === 0 ? `${50 + subtaskIndent}px` : `calc(50% + ${25 + subtaskIndent}px + 2.5px)`,
                width: `calc(50% - ${25 + subtaskIndent}px - 2.5px)`
            });

            const content = block.createDiv("dida-time-block-task-content");
            const cb = content.createEl("input", { type: "checkbox" });
            cb.checked = task.status === 2;
            const priorityClass = (task.priority || 0) === 5 ? "dida-priority-high" : (task.priority || 0) === 3 ? "dida-priority-medium" : (task.priority || 0) === 1 ? "dida-priority-low" : "";
            if (priorityClass) cb.classList.add(priorityClass);
            cb.setCssStyles({ marginRight: "8px", flexShrink: "0" });
            cb.onchange = async (e) => {
                e.stopPropagation();
                const idx = this.plugin.settings.tasks.findIndex(t => task.didaId === t.didaId);
                if (idx !== -1) {
                    await this.plugin.toggleTask(idx);
                    this.renderTaskList();
                }
            };
            const timeLabel = content.createDiv("dida-time-block-task-time");
            const startLabel = `${String(start.getHours()).padStart(2, "0")}:${String(start.getMinutes()).padStart(2, "0")}`;
            const endLabel = `${String(end.getHours()).padStart(2, "0")}:${String(end.getMinutes()).padStart(2, "0")}`;
            timeLabel.textContent = `${startLabel} - ${endLabel}`;
            timeLabel.onclick = (e) => {
                e.stopPropagation();
                const idx = this.plugin.settings.tasks.findIndex(t => task.didaId ? t.didaId === task.didaId : t.id === task.id);
                if (idx !== -1) {
                    const date = task.startDate || task.dueDate || this.selectedDate;
                    new DatePickerModal(this.app, date, async (d, allDay, endDate, repeatFlag) => {
                        await this.updateTaskSchedule(idx, d, allDay, endDate, repeatFlag);
                    }, timeLabel, this.plugin, idx, { popupClass: "dida-sidebar-date-popup" }).open();
                }
            };

            const titleDiv = block.createDiv("dida-time-block-task-title");
            this.renderTaskTitleContent(titleDiv, task.title || "");
            const parentLabel = this.shouldShowTimeBlockParentLabel(task) ? this.getTaskParentLabel(task) : "";
            if (parentLabel) {
                block.createDiv({
                    cls: "dida-time-block-parent-label",
                    text: `↳ ${parentLabel}`
                });
            }
            this.renderTimeBlockChildToggle(block, task);
            titleDiv.contentEditable = "true";
            titleDiv.setCssStyles({
                outline: "none",
                cursor: "text",
                wordBreak: "break-word",
                textDecoration: task.status === 2 ? "line-through" : ""
            });
            let originalTitle = task.title;
            titleDiv.onfocus = () => { originalTitle = titleDiv.textContent || ""; };
            titleDiv.onblur = async () => {
                const newTitle = titleDiv.textContent?.trim() || "";
                if (newTitle && newTitle !== originalTitle) {
                    const idx = this.plugin.settings.tasks.findIndex(t => task.didaId ? t.didaId === task.didaId : t.id === task.id);
                    if (idx !== -1) {
                        const t = this.plugin.settings.tasks[idx];
                        const oldTitle = t.title;
                        t.title = newTitle;
                        t.updatedAt = new Date().toISOString();
                        await this.plugin.saveSettings();
                        if (this.plugin.settings.accessToken && t.didaId) this.plugin.syncTaskToDidaListInBackground(t);
                        if (t.didaId) {
                            const leaves = this.app.workspace.getLeavesOfType(TASK_VIEW_TYPE);
                            if (leaves.length > 0 && (leaves[0].view as any).updateNativeTaskTitle) {
                                try { await (leaves[0].view as any).updateNativeTaskTitle(t, oldTitle, newTitle); } catch (e) { }
                            }
                        }
                    }
                } else if (!newTitle) {
                    titleDiv.textContent = originalTitle || "";
                }
            };
            titleDiv.onkeydown = (e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    titleDiv.blur();
                }
            };

            const deleteBtn = block.createEl("button", { cls: "dida-task-delete" });
            setIconElement(deleteBtn, "x");
            deleteBtn.onclick = async (e) => {
                e.stopPropagation();
                e.preventDefault();
                if (confirm(this.t("taskView.deleteTaskConfirm", { title: task.title }))) {
                    const idx = this.plugin.settings.tasks.findIndex(t => task.didaId ? t.didaId === task.didaId : t.id === task.id);
                    if (idx !== -1) await this.plugin.deleteTask(idx);
                }
            };

            let tooltip: HTMLElement | null = null;
            let tooltipKeyHandler: ((e: KeyboardEvent) => void) | null = null;
            const hideTooltip = () => {
                if (tooltip && tooltip.parentElement) tooltip.parentElement.removeChild(tooltip);
                tooltip = null;
                if (tooltipKeyHandler) {
                    document.removeEventListener("keyup", tooltipKeyHandler);
                    tooltipKeyHandler = null;
                }
            };
            const moveTooltip = (e: MouseEvent) => {
                if (tooltip) {
                    tooltip.setCssStyles({
                        left: e.clientX + 12 + "px",
                        top: e.clientY + 12 + "px"
                    });
                }
            };
            const showTooltip = (e: MouseEvent) => {
                if (e.ctrlKey || (e as any).metaKey) {
                    if (!tooltip) {
                        const el = document.createElement("div");
                        el.className = "dida-time-block-tooltip";
                        el.textContent = `${startLabel} - ${endLabel}  ·  ${task.title || ""}`;
                        document.body.appendChild(el);
                        tooltip = el;
                        tooltipKeyHandler = (evt: KeyboardEvent) => {
                            if (!evt.ctrlKey && !(evt as any).metaKey) hideTooltip();
                        };
                        document.addEventListener("keyup", tooltipKeyHandler);
                    }
                    moveTooltip(e);
                } else {
                    hideTooltip();
                }
            };
            block.addEventListener("mouseenter", showTooltip);
            block.addEventListener("mousemove", showTooltip);
            block.addEventListener("mouseleave", hideTooltip);

            let durationMinutes = 60 * end.getHours() + end.getMinutes() - (60 * start.getHours() + start.getMinutes());
            if (durationMinutes < 0) durationMinutes += 1440;
            durationMinutes = snapDuration(durationMinutes);

            block.addEventListener("mousedown", (e) => {
                const target = e.target as HTMLElement;
                if (target !== cb && target !== titleDiv && !titleDiv.contains(target) && target !== deleteBtn && !deleteBtn.contains(target)) {
                    e.preventDefault();
                    const parent = block.parentElement;
                    if (parent) {
                        const height = parent.offsetHeight;
                        if (height) {
                            const startY = e.clientY;
                            const startTop = block.offsetTop;
                            const stepHeight = height / (1440 / TIME_GRID_STEP_MINUTES);
                            const startHeight = Math.max(stepHeight, durationMinutes / 1440 * height);
                            block.setCssStyles({ height: `${startHeight / height * 100}%` });
                            const onMove = (ev: MouseEvent) => {
                                const diff = ev.clientY - startY;
                                let newTop = Math.round((startTop + diff) / stepHeight) * stepHeight;
                                const maxTop = Math.max(0, height - startHeight);
                                if (newTop < 0) newTop = 0;
                                if (newTop > maxTop) newTop = maxTop;
                                block.setCssStyles({ top: (newTop / height) * 100 + "%" });
                                if (timeLabel && block.parentElement) {
                                    const parentHeight = block.parentElement.offsetHeight || 0;
                                    if (parentHeight > 0) {
                                        const startPct = block.offsetTop / parentHeight * 100;
                                        const endPct = (startPct + block.offsetHeight / parentHeight * 100) / 100 * 24 * 60;
                                        const startHour = this.plugin.settings.timeBlockStartHour || 0;
                                        let startMin = snapMinutes(startPct / 100 * 24 * 60 + 60 * startHour);
                                        let endMin = snapMinutes(endPct + 60 * startHour);
                                        if (startMin >= 1440) startMin -= 1440;
                                        if (endMin >= 1440) endMin -= 1440;
                                        if (startMin < 0) startMin = 0;
                                        if (endMin < 0) endMin = 0;
                                        const sh = Math.floor(startMin / 60).toString().padStart(2, "0");
                                        const sm = (startMin % 60).toString().padStart(2, "0");
                                        const eh = Math.floor(endMin / 60).toString().padStart(2, "0");
                                        const em = (endMin % 60).toString().padStart(2, "0");
                                        timeLabel.textContent = `${sh}:${sm} - ${eh}:${em}`;
                                    }
                                }
                            };
                            const onUp = async () => {
                                document.removeEventListener("mousemove", onMove);
                                document.removeEventListener("mouseup", onUp);
                                const parentHeight = parent.offsetHeight;
                                if (parentHeight) {
                                    const startPct = block.offsetTop / parentHeight * 100;
                                    const startHour = this.plugin.settings.timeBlockStartHour || 0;
                                    const startMin = gridStartMinutes(startPct / 100 * 24 * 60, startHour);
                                    const endMin = startMin + durationMinutes;
                                    const idx = this.plugin.settings.tasks.findIndex(t => task.didaId ? t.didaId === task.didaId : t.id === task.id);
                                    if (idx !== -1) {
                                        const startDate = dateAtMinutes(this.selectedDate!, startMin);
                                        const endDate = dateAtMinutes(this.selectedDate!, endMin);
                                        this.plugin.settings.tasks[idx].startDate = startDate.toISOString();
                                        this.plugin.settings.tasks[idx].dueDate = endDate.toISOString();
                                        this.plugin.settings.tasks[idx].updatedAt = new Date().toISOString();
                                        await this.plugin.saveSettings();
                                        if (this.plugin.settings.accessToken && task.didaId) {
                                            try { await this.plugin.updateTaskInDidaList(this.plugin.settings.tasks[idx]); } catch (e) { }
                                        }
                                        this.renderTaskList();
                                    }
                                }
                            };
                            document.addEventListener("mousemove", onMove);
                            document.addEventListener("mouseup", onUp);
                        }
                    }
                }
            });

            this.makeTaskBlockResizable(block, task, timeLabel);
        }
    }

    makeTaskBlockResizable(block: HTMLElement, task: any, timeLabel: HTMLElement) {
        const topHandle = block.createDiv("dida-time-block-resize-handle dida-time-block-resize-top");
        const bottomHandle = block.createDiv("dida-time-block-resize-handle dida-time-block-resize-bottom");
        let resizing = false;
        let activeHandle: "top" | "bottom" | null = null;
        let startY = 0;
        let startHeight = 0;
        let startTop = 0;

        const updateTimeLabel = () => {
            if (timeLabel) {
                const parentHeight = block.parentElement ? block.parentElement.offsetHeight : 0;
                if (parentHeight) {
                    const startPct = block.offsetTop / parentHeight * 100;
                    const endPct = (startPct + block.offsetHeight / parentHeight * 100) / 100 * 24 * 60;
                    const startHour = this.plugin.settings.timeBlockStartHour || 0;
                    let startMin = snapMinutes(startPct / 100 * 24 * 60 + 60 * startHour);
                    let endMin = snapMinutes(endPct + 60 * startHour);
                    if (startMin >= 1440) startMin -= 1440;
                    if (endMin >= 1440) endMin -= 1440;
                    if (startMin < 0) startMin = 0;
                    if (endMin < 0) endMin = 0;
                    const sh = Math.floor(startMin / 60).toString().padStart(2, "0");
                    const sm = (startMin % 60).toString().padStart(2, "0");
                    const eh = Math.floor(endMin / 60).toString().padStart(2, "0");
                    const em = (endMin % 60).toString().padStart(2, "0");
                    timeLabel.textContent = `${sh}:${sm} - ${eh}:${em}`;
                }
            }
        };

        const startResize = (e: MouseEvent, handle: "top" | "bottom") => {
            resizing = true;
            activeHandle = handle;
            startY = e.clientY;
            const parentHeight = block.parentElement ? block.parentElement.offsetHeight : 0;
            if (parentHeight) {
                const stepHeight = parentHeight / (1440 / TIME_GRID_STEP_MINUTES);
                startTop = Math.round(block.offsetTop / stepHeight) * stepHeight;
                const snappedBottom = Math.round((block.offsetTop + block.offsetHeight) / stepHeight) * stepHeight;
                startHeight = Math.max(stepHeight, snappedBottom - startTop);
                block.setCssStyles({
                    top: `${startTop / parentHeight * 100}%`,
                    height: `${startHeight / parentHeight * 100}%`
                });
            } else {
                startHeight = block.offsetHeight;
                startTop = block.offsetTop;
            }
            e.preventDefault();
            e.stopPropagation();
        };

        topHandle.onmousedown = (e) => startResize(e, "top");
        bottomHandle.onmousedown = (e) => startResize(e, "bottom");

        document.addEventListener("mousemove", (e) => {
            if (!resizing) return;
            const parentHeight = block.parentElement ? block.parentElement.offsetHeight : 0;
            if (!parentHeight) return;
            const diff = e.clientY - startY;
            const stepHeight = parentHeight / (1440 / TIME_GRID_STEP_MINUTES);
            if (activeHandle === "top") {
                const fixedBottom = startTop + startHeight;
                const newTop = clampMinutes(Math.round((startTop + diff) / stepHeight) * stepHeight, 0, fixedBottom - stepHeight);
                const topPct = newTop / parentHeight * 100;
                block.setCssStyles({ top: topPct + "%" });
                const newHeight = fixedBottom - newTop;
                block.setCssStyles({ height: (newHeight / parentHeight) * 100 + "%" });
                updateTimeLabel();
            } else if (activeHandle === "bottom") {
                const bottom = clampMinutes(Math.round((startTop + startHeight + diff) / stepHeight) * stepHeight, startTop + stepHeight, parentHeight);
                const newHeight = bottom - startTop;
                block.setCssStyles({ height: (newHeight / parentHeight) * 100 + "%" });
                updateTimeLabel();
            }
        });

        document.addEventListener("mouseup", async () => {
            if (!resizing) return;
            resizing = false;
            const parentHeight = block.parentElement ? block.parentElement.offsetHeight : 0;
            if (parentHeight) {
                const startPct = block.offsetTop / parentHeight * 100;
                const endPct = (startPct + block.offsetHeight / parentHeight * 100) / 100 * 24 * 60;
                const startHour = this.plugin.settings.timeBlockStartHour || 0;
                const startMin = gridStartMinutes(startPct / 100 * 24 * 60, startHour);
                const endMin = startHour * 60 + clampMinutes(snapMinutes(endPct), TIME_GRID_STEP_MINUTES, 1440);
                const idx = this.plugin.settings.tasks.findIndex(t => task.didaId ? t.didaId === task.didaId : t.id === task.id);
                if (idx !== -1) {
                    const startDate = dateAtMinutes(this.selectedDate!, startMin);
                    const endDate = dateAtMinutes(this.selectedDate!, Math.max(startMin + TIME_GRID_STEP_MINUTES, endMin));
                    this.plugin.settings.tasks[idx].startDate = startDate.toISOString();
                    this.plugin.settings.tasks[idx].dueDate = endDate.toISOString();
                    this.plugin.settings.tasks[idx].updatedAt = new Date().toISOString();
                    await this.plugin.saveSettings();
                    if (this.plugin.settings.accessToken && task.didaId) {
                        try { await this.plugin.updateTaskInDidaList(this.plugin.settings.tasks[idx]); } catch (e) { }
                    }
                    this.renderTaskList();
                }
            }
        });
    }


    async toggleTask(index: number) {
        await this.plugin.toggleTask(index);
        this.renderTaskList();
    }

    async deleteTask(index: number) {
        await this.plugin.deleteTask(index);
    }

    toggleProjectCollapse(header: HTMLElement, container: HTMLElement, projectName: string) {
        if (container.classList.contains("collapsed")) {
            container.classList.remove("collapsed");
            header.classList.remove("collapsed");
            this.plugin.settings.projectCollapsedStates[projectName] = false;
        } else {
            container.classList.add("collapsed");
            header.classList.add("collapsed");
            this.plugin.settings.projectCollapsedStates[projectName] = true;
        }
        this.plugin.saveSettings();
    }

    async reorderProjects(draggedProject: string, targetProject: string) {
        const projectMap = new Map<string, boolean>();
        this.plugin.settings.tasks.forEach(task => {
            if (!task.parentId && task.status !== 2) {
                const projectInfo = this.plugin.resolveTaskProjectInfo(task);
                const pName = projectInfo.name;
                if ((this.plugin.settings.showArchivedProjects || projectInfo.isArchived !== true) && this.plugin.isProjectVisible(projectInfo.id, projectInfo.name)) {
                    if (!projectMap.has(pName)) {
                        projectMap.set(pName, true);
                    }
                }
            }
        });

        const currentProjects = Array.from(projectMap.keys());
        let order = this.plugin.settings.projectOrder || [];

        // Ensure all current projects are in the order list
        currentProjects.forEach(p => {
            if (!order.includes(p)) order.push(p);
        });

        // Filter out projects that no longer exist
        order = order.filter(p => currentProjects.includes(p));

        const fromIndex = order.indexOf(draggedProject);
        let toIndex = order.indexOf(targetProject);

        if (fromIndex !== -1 && toIndex !== -1) {
            order.splice(fromIndex, 1);
            toIndex = order.indexOf(targetProject);
            order.splice(toIndex, 0, draggedProject);

            this.plugin.settings.projectOrder = order;
            await this.plugin.saveSettings();
            await this.renderTaskList();
        }
    }

    showAddTaskModal(
        projectName: string = INBOX_PROJECT_NAME,
        projectId: string = "inbox",
        target: HTMLElement | null = null,
        defaultDate: Date = new Date()
    ) {
        const projects = this.plugin.getAvailableProjectConfigs().map(project => ({ id: project.id, name: project.name }));
        new AddTaskModal(this.app, async (title, project, schedule) => {
            await this.plugin.addTask(title, project.name, project.id, true, null, schedule);
            await this.renderTaskList();
        }, {
            plugin: this.plugin,
            projects: projects.length > 0 ? projects : [{ id: projectId, name: projectName }],
            defaultProjectId: projectId,
            defaultDate,
            triggerElement: target,
            scopeElement: this.containerEl
        }).open();
    }

    toggleTaskDetails(taskItem: HTMLElement, task: any, tab: string = "task-tab") {
        // Remove existing details
        document.querySelectorAll(".dida-task-details").forEach(el => {
            if (!taskItem.contains(el)) el.remove();
        });

        const existing = taskItem.querySelector(".dida-task-details");
        if (existing) {
            existing.remove();
            taskItem.setAttribute("draggable", "true");
            if (this.lastOpenTaskItem === taskItem) this.lastOpenTaskItem = null;
            return;
        }

        const details = taskItem.createDiv("dida-task-details");
        // 禁用当前任务项拖拽，并恢复上一个任务项的拖拽
        if (this.lastOpenTaskItem && this.lastOpenTaskItem !== taskItem && this.lastOpenTaskItem.hasAttribute("draggable")) {
            this.lastOpenTaskItem.setAttribute("draggable", "true");
        }
        taskItem.setAttribute("draggable", "false");
        this.lastOpenTaskItem = taskItem;

        const taskIndex = this.resolveTaskOriginalIndex(task);
        const currentTask = taskIndex !== -1 ? this.plugin.settings.tasks[taskIndex] : null;

        if (currentTask) {
            currentTask.content = typeof currentTask.content === "string" ? currentTask.content : (currentTask.content || "");
            currentTask.desc = typeof currentTask.desc === "string" ? currentTask.desc : (currentTask.desc || "");
            currentTask.items = currentTask.items || [];

            // ---- 行内详情：标题 / 检查项 / 描述 / 底部信息，参考滴答清单的详情面板
            const titleRow = details.createDiv("dida-task-detail-header");
            const titleInput = titleRow.createEl("textarea", {
                cls: "dida-task-detail-title-input"
            });
            titleInput.value = currentTask.title || "";
            titleInput.placeholder = this.t("taskView.detailTitlePlaceholder");
            titleInput.spellcheck = false;
            titleInput.rows = 1;
            const autoGrowTitle = () => {
                titleInput.setCssStyles({ height: "auto" });
                titleInput.setCssStyles({ height: `${Math.max(24, titleInput.scrollHeight)}px` });
            };
            titleInput.addEventListener("input", autoGrowTitle);
            window.setTimeout(autoGrowTitle, 0);

            const checkSection = details.createDiv("dida-task-detail-check-items");
            const checkList = checkSection.createDiv("dida-check-items-list");
            const addCheckItemBtn = checkSection.createEl("button", { cls: "dida-task-detail-add-check" });
            setIconElement(addCheckItemBtn, "plus");
            addCheckItemBtn.createSpan({ text: this.t("timeline.addCheckItem") });

            const renderCheckItems = () => {
                checkList.empty();
                checkSection.toggleClass("is-empty", !(currentTask.items && currentTask.items.length > 0));
                if (currentTask.items && currentTask.items.length > 0) {
                    currentTask.items.forEach((item: any, idx: number) => {
                        const itemDiv = checkList.createDiv("dida-check-item dida-task-detail-check-item");
                        const cb = createTaskDetailCheckbox(itemDiv, item.status === 1, item.title || this.t("timeline.checkItemPlaceholder"));

                        const input = itemDiv.createEl("input", {
                            type: "text",
                            value: item.title,
                            cls: item.status === 1 ? "dida-task-completed dida-task-detail-check-input" : "dida-task-detail-check-input",
                            placeholder: this.t("timeline.checkItemPlaceholder")
                        });

                        cb.onchange = () => {
                            item.status = cb.checked ? 1 : 0;
                            if (cb.checked) {
                                item.completedTime = new Date().toISOString();
                                input.classList.add("dida-task-completed");
                            } else {
                                item.completedTime = null;
                                input.classList.remove("dida-task-completed");
                            }
                            this.updateSubtask(taskIndex, idx, item);
                        };

                        input.onchange = () => {
                            item.title = input.value;
                            cb.setAttribute("aria-label", item.title || this.t("timeline.checkItemPlaceholder"));
                            this.updateSubtask(taskIndex, idx, item);
                        };

                        const delBtn = itemDiv.createEl("button", { cls: "dida-task-delete dida-task-detail-check-delete" });
                        setIconElement(delBtn, "x");
                        delBtn.onclick = (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            currentTask.items.splice(idx, 1);
                            this.updateTaskSubtasksImmediate(taskIndex, currentTask.items);
                            renderCheckItems();
                        };
                    });
                }
            };
            renderCheckItems();

            addCheckItemBtn.onclick = () => {
                if (!currentTask.items) currentTask.items = [];
                currentTask.items.push({
                    id: Date.now().toString(),
                    title: "",
                    status: 0,
                    sortOrder: currentTask.items.length
                });
                this.updateTaskSubtasks(taskIndex, currentTask.items);
                renderCheckItems();
                const checkInputs = Array.from(checkList.querySelectorAll("input[type=\"text\"]")) as HTMLInputElement[];
                const lastInput = checkInputs[checkInputs.length - 1];
                if (lastInput) lastInput.focus();
            };

            const contentRow = details.createDiv("dida-task-detail-content");
            let contentField = "content";
            let contentValue = currentTask.content || "";
            if (currentTask.kind === "CHECKLIST") {
                contentField = "desc";
                contentValue = currentTask.desc || "";
            }

            const contentTextarea = contentRow.createEl("textarea", { cls: "dida-task-detail-textarea" });
            contentTextarea.placeholder = this.t("timeline.contentPlaceholder");
            contentTextarea.value = contentValue;
            const autoGrowTextarea = () => {
                contentTextarea.setCssStyles({ height: "auto" });
                contentTextarea.setCssStyles({ height: `${Math.max(64, contentTextarea.scrollHeight)}px` });
            };
            contentTextarea.addEventListener("input", autoGrowTextarea);
            window.setTimeout(autoGrowTextarea, 0);

            const footer = details.createDiv("dida-task-detail-footer");
            const projectSpan = footer.createEl("span", { cls: "dida-task-detail-project dida-clickable-project" });
            setTextWithIcon(projectSpan, this.plugin.getProjectDisplayName(currentTask.projectName || INBOX_PROJECT_NAME), "folder");
            projectSpan.title = this.t("taskView.switchProject");
            projectSpan.onclick = (event) => {
                event.stopPropagation();
                this.openProjectSwitchMenu(currentTask, projectSpan);
            };

            const priorityBtn = footer.createEl("button", { cls: "dida-task-detail-priority-btn" });
            setIconElement(priorityBtn, "flag");
            priorityBtn.title = this.t("taskView.priorityLabel");
            this.applyPriorityButtonState(priorityBtn, currentTask.priority || 0);
            priorityBtn.onclick = (event) => {
                event.stopPropagation();
                this.openPriorityMenu(currentTask, priorityBtn);
            };
            const dateChip = footer.createEl("span", { cls: "dida-task-detail-date dida-clickable-date" });
            dateChip.title = this.t("timeline.setDueDate");
            const dueValue = currentTask.dueDate || currentTask.startDate;
            const dueDate = dueValue ? new Date(dueValue) : null;
            const hasValidDue = !!dueDate && !Number.isNaN(dueDate.getTime());
            if (hasValidDue && dueDate) {
                const timeLabel = `${String(dueDate.getHours()).padStart(2, "0")}:${String(dueDate.getMinutes()).padStart(2, "0")}`;
                const dayLabel = this.formatTaskRowDateLabel(dueValue);
                dateChip.textContent = currentTask.isAllDay
                    ? `${dayLabel} · ${this.t("schedule.allDay")}`
                    : `${dayLabel} ${timeLabel}`;
                const todayStart = new Date();
                todayStart.setHours(0, 0, 0, 0);
                const compareDay = new Date(dueDate);
                compareDay.setHours(0, 0, 0, 0);
                if (currentTask.status !== 2 && compareDay.getTime() < todayStart.getTime()) {
                    dateChip.addClass("overdue");
                } else if (compareDay.getTime() === todayStart.getTime()) {
                    dateChip.addClass("today");
                }
            } else {
                dateChip.textContent = this.t("taskView.setDate");
                dateChip.addClass("is-empty");
            }

            if (currentTask.didaId) {
                this.plugin.findFilesWithDidaId(currentTask.didaId).then(files => {
                    if (files.length > 0) {
                        const linkText = files.length === 1 ? "🔗 " + files[0].basename : "🔗 " + this.t("taskView.linkedFiles", { count: files.length });
                        const jumpBtn = footer.createEl("button", { text: linkText, cls: "dida-task-jump-btn dida-task-detail-link-btn" });
                        jumpBtn.onclick = async () => {
                            await this.plugin.jumpToDidaIdInFile(currentTask.didaId!, jumpBtn);
                        };

                        const unlinkBtn = footer.createEl("button", { cls: "dida-task-delete-link-btn", title: this.t("taskView.unlinkMarkdown") });
                        setIconElement(unlinkBtn, "x");
                        unlinkBtn.onclick = async (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            if (confirm(this.t("taskView.confirmRemoveAllLinks"))) {
                                await this.plugin.deleteDidaIdFromMarkdown(currentTask.didaId!);
                                details.remove();
                            }
                        };
                    }
                });
            }

            let savedTitle = currentTask.title;
            let savedContent = contentValue;
            const flushDetails = async () => {
                const nextTitle = (titleInput.value || "").trim();
                const nextContent = contentTextarea.value;
                if (!nextTitle) {
                    titleInput.value = savedTitle;
                    return;
                }
                if (nextTitle === savedTitle && nextContent === savedContent) return;
                savedTitle = nextTitle;
                savedContent = nextContent;
                const liveIndex = this.resolveTaskOriginalIndex(currentTask);
                if (liveIndex === -1) return;
                await this.saveTaskDetails(liveIndex, nextTitle, nextContent, contentField);
                const mainRow = taskItem.querySelector(".dida-task-main-row");
                const titleEl = mainRow?.querySelector(".dida-task-title, .dida-task-completed");
                if (titleEl) this.renderTaskTitleContent(titleEl as HTMLElement, nextTitle);
            };

            // 详情里的日期：点开日期/时间选择器，先落盘当前编辑内容
            dateChip.onclick = async (e) => {
                e.stopPropagation();
                await flushDetails();
                const liveIndex = this.resolveTaskOriginalIndex(currentTask);
                if (liveIndex === -1) return;
                new DatePickerModal(this.app, currentTask.startDate || currentTask.dueDate || null, async (date, isAllDay, endDate, repeatFlag) => {
                    await this.updateTaskSchedule(liveIndex, date, isAllDay, endDate, repeatFlag);
                }, dateChip, this.plugin, liveIndex, { popupClass: "dida-sidebar-date-popup" }).open();
            };

            // 滴答式自动保存：失焦即保存，不再需要“保存”按钮
            titleInput.addEventListener("blur", () => { void flushDetails(); });
            contentTextarea.addEventListener("blur", () => { void flushDetails(); });
            titleInput.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    void flushDetails();
                    titleInput.blur();
                }
            });
            contentTextarea.addEventListener("keydown", (e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void flushDetails();
                    contentTextarea.blur();
                }
            });

            if (tab === "check-items-tab" && currentTask.items && currentTask.items.length > 0) {
                window.setTimeout(() => checkSection.scrollIntoView({ block: "nearest" }), 60);
            }
            // 移动端展开详情时不自动弹出虚拟键盘。
            if (!Platform.isMobile) {
                setTimeout(() => {
                    titleInput.focus();
                    titleInput.select();
                }, 100);
            }
        }
    }

    async updateTaskSchedule(index: number, date: Date | null, isAllDay: boolean, endDate?: Date, repeatFlag?: string | null) {
        const task = this.plugin.settings.tasks[index];
        if (!task) return;

        const oldDate = task.dueDate || task.startDate || null;
        if (!date) {
            task.startDate = null as any;
            task.dueDate = null as any;
            task.isAllDay = false;
            task.repeatFlag = undefined;
        } else {
            const start = new Date(date);
            const due = new Date(endDate || date);
            if (isAllDay) {
                start.setHours(0, 0, 0, 0);
                due.setHours(0, 0, 0, 0);
            } else if (due.getTime() <= start.getTime()) {
                due.setTime(start.getTime() + 15 * 60 * 1000);
            }
            task.startDate = this.plugin.formatDidaDateTime(start);
            task.dueDate = this.plugin.formatDidaDateTime(due);
            task.isAllDay = isAllDay;
            task.repeatFlag = repeatFlag || undefined;
        }

        task.updatedAt = new Date().toISOString();
        await this.plugin.saveSettings();
        if (task.didaId) {
            await this.updateNativeTaskDueDate(task, oldDate, task.dueDate || null);
        }
        await this.renderTaskList();
        if (this.plugin.settings.accessToken && task.didaId) {
            setTimeout(async () => {
                try { await this.plugin.updateTaskInDidaList(task); } catch (e) { }
            }, 0);
        }
    }

    async updateTaskStartDate(index: number, date: Date | null, isAllDay: boolean) {
        const task = this.plugin.settings.tasks[index];
        if (task) {
            const oldDate = task.startDate;
            let newDateStr: string | null = null;

            if (date) {
                if (isAllDay) {
                    const dt = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
                    const y = dt.getUTCFullYear();
                    const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
                    const d = String(dt.getUTCDate()).padStart(2, "0");
                    const h = String(dt.getUTCHours()).padStart(2, "0");
                    const min = String(dt.getUTCMinutes()).padStart(2, "0");
                    const s = String(dt.getUTCSeconds()).padStart(2, "0");
                    newDateStr = `${y}-${m}-${d}T${h}:${min}:${s}+0000`;
                } else {
                    const y = date.getFullYear();
                    const m = String(date.getMonth() + 1).padStart(2, "0");
                    const d = String(date.getDate()).padStart(2, "0");
                    const h = String(date.getHours()).padStart(2, "0");
                    const min = String(date.getMinutes()).padStart(2, "0");
                    const s = String(date.getSeconds()).padStart(2, "0");
                    const offset = date.getTimezoneOffset();
                    const oh = Math.abs(Math.floor(offset / 60));
                    const om = Math.abs(offset % 60);
                    const tz = (offset <= 0 ? "+" : "-") + String(oh).padStart(2, "0") + String(om).padStart(2, "0");
                    newDateStr = `${y}-${m}-${d}T${h}:${min}:${s}${tz}`;
                }
            }

            const changed = task.startDate !== newDateStr;
            task.startDate = newDateStr;
            task.isAllDay = isAllDay;
            if (!isAllDay && !task.dueDate) task.dueDate = newDateStr;

            task.updatedAt = new Date().toISOString();
            await this.plugin.saveSettings();

            if (changed && task.didaId) {
                await this.updateNativeTaskDueDate(task, oldDate, task.dueDate || newDateStr || null);
            }

            this.renderTaskList();

            if (this.plugin.settings.accessToken && task.didaId) {
                setTimeout(async () => {
                    try {
                        await this.plugin.updateTaskInDidaList(task);
                    } catch (e) { }
                }, 0);
            }
        }
    }

    async updateTaskDueDate(index: number, date: Date | null, isAllDay: boolean) {
        const task = this.plugin.settings.tasks[index];
        if (task) {
            const oldDate = task.dueDate;
            let newDateStr: string | null = null;
            if (date) {
                if (isAllDay) {
                    const y = date.getFullYear();
                    const m = String(date.getMonth() + 1).padStart(2, "0");
                    const d = String(date.getDate()).padStart(2, "0");
                    const h = String(date.getHours()).padStart(2, "0");
                    const min = String(date.getMinutes()).padStart(2, "0");
                    const s = String(date.getSeconds()).padStart(2, "0");
                    const offset = date.getTimezoneOffset();
                    const oh = Math.abs(Math.floor(offset / 60));
                    const om = Math.abs(offset % 60);
                    const tz = (offset <= 0 ? "+" : "-") + String(oh).padStart(2, "0") + String(om).padStart(2, "0");
                    newDateStr = `${y}-${m}-${d}T${h}:${min}:${s}${tz}`;
                } else {
                    const y = date.getFullYear();
                    const m = String(date.getMonth() + 1).padStart(2, "0");
                    const d = String(date.getDate()).padStart(2, "0");
                    const h = String(date.getHours()).padStart(2, "0");
                    const min = String(date.getMinutes()).padStart(2, "0");
                    const s = String(date.getSeconds()).padStart(2, "0");
                    const offset = date.getTimezoneOffset();
                    const oh = Math.abs(Math.floor(offset / 60));
                    const om = Math.abs(offset % 60);
                    const tz = (offset <= 0 ? "+" : "-") + String(oh).padStart(2, "0") + String(om).padStart(2, "0");
                    newDateStr = `${y}-${m}-${d}T${h}:${min}:${s}${tz}`;
                }
            }

            task.dueDate = newDateStr;
            task.isAllDay = isAllDay;
            task.updatedAt = new Date().toISOString();
            await this.plugin.saveSettings();

            if (task.didaId) {
                await this.updateNativeTaskDueDate(task, oldDate, newDateStr);
            }

            this.renderTaskList();
            if (this.plugin.settings.accessToken && task.didaId) {
                setTimeout(async () => {
                    try {
                        await this.plugin.updateTaskInDidaList(task);
                    } catch (e) { }
                }, 0);
            }
        }
    }

    private priorityLabel(priority: number): string {
        if (priority === 5) return this.t("taskView.priorityHigh");
        if (priority === 3) return this.t("taskView.priorityMedium");
        if (priority === 1) return this.t("taskView.priorityLow");
        return this.t("taskView.priorityNone");
    }

    /**
     * 弹出菜单的开关：点击同一个锚点第二次时只关闭，不再重开。
     * Obsidian 的菜单在点击外部时会先自行关闭并触发 onHide，
     * 因此用一个很短的时间窗把“关掉它的那一次点击”识别出来。
     */
    private showToggleMenu(anchor: HTMLElement, build: (menu: Menu) => void) {
        const now = Date.now();
        const lastClosed = this.lastPopupClose;
        this.lastPopupClose = { anchor: null, at: 0 };
        if (lastClosed.anchor === anchor && now - lastClosed.at < 400) {
            return;
        }
        const menu = new Menu();
        build(menu);
        menu.onHide(() => {
            this.lastPopupClose = { anchor, at: Date.now() };
        });
        const rect = anchor.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, anchor.ownerDocument);
    }

    private buildPriorityMenuTitle(label: string, kind: string): DocumentFragment {
        const fragment = document.createDocumentFragment();
        const iconEl = document.createElement("span");
        iconEl.className = `dida-priority-menu-icon dida-priority-menu-icon-${kind}`;
        setIconElement(iconEl, "flag");
        fragment.appendChild(iconEl);
        fragment.appendChild(document.createTextNode(label));
        return fragment;
    }

    private priorityClassName(priority: number): string {
        if (priority === 5) return "high";
        if (priority === 3) return "medium";
        if (priority === 1) return "low";
        return "none";
    }

    private applyPriorityClass(element: HTMLElement, priority: number) {
        element.classList.remove("dida-priority-high", "dida-priority-medium", "dida-priority-low");
        if (priority === 5) element.classList.add("dida-priority-high");
        else if (priority === 3) element.classList.add("dida-priority-medium");
        else if (priority === 1) element.classList.add("dida-priority-low");
    }

    private applyPriorityButtonState(button: HTMLElement, priority: number) {
        button.classList.remove("dida-priority-high", "dida-priority-medium", "dida-priority-low");
        if (priority === 5) button.classList.add("dida-priority-high");
        else if (priority === 3) button.classList.add("dida-priority-medium");
        else if (priority === 1) button.classList.add("dida-priority-low");
        button.setAttribute("aria-label", this.priorityLabel(priority));
    }

    private openPriorityMenu(task: DidaTask, anchor: HTMLElement) {
        const current = task.priority || 0;
        this.showToggleMenu(anchor, menu => {
            ([
                { value: 5, label: this.t("taskView.priorityMenuHigh") },
                { value: 3, label: this.t("taskView.priorityMenuMedium") },
                { value: 1, label: this.t("taskView.priorityMenuLow") },
                { value: 0, label: this.t("taskView.priorityNone") }
            ] as Array<{ value: number; label: string }>).forEach(option => {
                menu.addItem(item => {
                    item.setTitle(this.buildPriorityMenuTitle(option.label, this.priorityClassName(option.value)))
                        .setChecked(current === option.value)
                        .onClick(async () => {
                            const idx = this.resolveTaskOriginalIndex(task);
                            if (idx === -1) {
                                new Notice(this.t("taskView.notFoundPriority"));
                                return;
                            }
                            await this.setTaskPriority(idx, option.value);
                        });
                });
            });
        });
    }

    /** 详情底部的项目名按钮：点击切换任务所属分组。 */
    private openProjectSwitchMenu(task: DidaTask, anchor: HTMLElement) {
        const seen = new Set<string>();
        const currentProjectId = task.projectId || "";
        const entries = [
            { id: "inbox", name: this.plugin.getProjectDisplayName(INBOX_PROJECT_NAME) },
            ...this.plugin.getProjectCatalog()
                .filter(project => !project.isArchived && !!project.id)
                .map(project => ({ id: project.id, name: this.plugin.getProjectDisplayName(project.name) }))
        ];
        this.showToggleMenu(anchor, menu => {
            entries.forEach(entry => {
                const key = entry.id === "inbox" ? "inbox" : entry.id;
                if (seen.has(key)) return;
                seen.add(key);
                const isCurrent = entry.id === currentProjectId || (entry.id === "inbox" && currentProjectId.includes("inbox"));
                menu.addItem(item => item
                    .setTitle(entry.name)
                    .setChecked(isCurrent)
                    .onClick(async () => {
                        if (isCurrent) return;
                        try {
                            await this.plugin.moveTaskToProject(task, entry.id);
                            new Notice(this.t("taskView.taskMovedTo", { name: entry.name }));
                            this.renderTaskList();
                        } catch (error: any) {
                            new Notice(error?.message || this.t("taskView.subtaskSetFailed"));
                        }
                    })
                );
            });
        });
    }

    private getTaskRowDateState(task: DidaTask): "overdue" | "today" | "future" | "none" {
        const value = task.startDate || task.dueDate;
        if (!value) return "none";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "none";
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const target = new Date(date);
        target.setHours(0, 0, 0, 0);
        if (task.status !== 2 && target.getTime() < today.getTime()) return "overdue";
        if (target.getTime() === today.getTime()) return "today";
        return "future";
    }

    formatTaskRowDateLabel(value: string | null | undefined): string {
        if (!value) return "";
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) return "";
        const target = new Date(parsed);
        target.setHours(0, 0, 0, 0);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const diffDays = Math.round((target.getTime() - today.getTime()) / 86400000);
        if (diffDays === 0) return this.t("taskView.dueToday");
        if (diffDays === 1) return this.t("taskView.dueTomorrow");
        if (diffDays === -1) return this.t("taskView.dueYesterday");
        return `${target.getMonth() + 1}/${target.getDate()}`;
    }

    async cycleTaskPriority(index: number) {
        const task = this.plugin.settings.tasks[index];
        if (!task) return;
        const current = task.priority || 0;
        await this.setTaskPriority(index, current === 0 ? 1 : current === 1 ? 3 : current === 3 ? 5 : 0);
    }

    async setTaskPriority(index: number, priority: number) {
        const task = this.plugin.settings.tasks[index];
        if (!task) return;
        task.priority = priority;
        task.updatedAt = new Date().toISOString();
        await this.plugin.saveSettings();
        if (task.didaId) {
            await this.updateNativeTaskDueDate(task, task.dueDate, task.dueDate);
        }
        this.renderTaskList();
        if (this.plugin.settings.accessToken && task.didaId) {
            setTimeout(async () => {
                try {
                    await this.plugin.updateTaskInDidaList(task);
                } catch (e) { }
            }, 0);
        }
    }

    async saveTaskDetails(index: number, title: string, content: string, contentField: string = "content") {
        const task = this.plugin.settings.tasks[index];
        if (task) {
            const trimmed = title.trim();
            if (trimmed) {
                const titleChanged = task.title !== trimmed;
                const oldTitle = task.title;
                task.title = trimmed;
                if (task.items && task.items.length > 0) {
                    task.content = content;
                    task.desc = content;
                } else if (contentField === "desc") {
                    task.desc = content;
                } else {
                    task.content = content;
                }
                task.updatedAt = new Date().toISOString();
                await this.plugin.saveSettings();
                if (titleChanged && task.didaId) {
                    await this.updateNativeTaskTitle(task, oldTitle, trimmed);
                }
                if (task.didaId) {
                    this.plugin.syncTaskToDidaListInBackground(task);
                }
            } else {
                new Notice(this.t("notice.taskTitleEmpty"));
            }
        }
    }

    async updateNativeTaskDueDate(task: DidaTask, oldDueDate: string | null | undefined, newDueDate: string | null | undefined) {
        try {
            this.plugin._isUpdatingNativeTaskStatus = true;
            for (const file of this.app.vault.getMarkdownFiles()) {
                try {
                    const lines = (await this.app.vault.read(file)).split("\n");
                    let updated = false;
                    for (let i = 0; i < lines.length; i++) {
                        const line = lines[i];
                        const parsed = parseTaskLine(line);
                        if (parsed && parsed.didaId === task.didaId) {
                            lines[i] = formatTaskLine(line, {
                                startDate: task.startDate || null,
                                dueDate: newDueDate || null,
                                isAllDay: task.isAllDay,
                                priority: task.priority || 0,
                                repeatFlag: task.repeatFlag || null
                            }, this.t("common.untitledTask"));
                            updated = updated || lines[i] !== line;
                            continue;
                        }
                        if (line.includes(`[🔗Dida](obsidian://dida-task?didaId=${task.didaId})`)) {
                            lines[i] = formatTaskLine(line, {
                                startDate: task.startDate || null,
                                dueDate: newDueDate || null,
                                isAllDay: task.isAllDay,
                                priority: task.priority || 0,
                                repeatFlag: task.repeatFlag || null
                            });
                            updated = lines[i] !== line;
                        }
                    }
                    if (updated) {
                        await this.app.vault.modify(file, lines.join("\n"));
                    }
                } catch (e) { }
            }
        } catch (e) { }
        finally {
            this.plugin._isUpdatingNativeTaskStatus = false;
        }
    }

    convertDidaDateToNativeFormat(date: string | null) {
        if (!date) return null;
        try {
            const d = new Date(date);
            return d.getFullYear() + `-${String(d.getMonth() + 1).padStart(2, "0")}-` + String(d.getDate()).padStart(2, "0");
        } catch (e) {
            return null;
        }
    }

    async updateNativeTaskTitle(task: DidaTask, oldTitle: string, newTitle: string) {
        try {
            this.plugin._isUpdatingNativeTaskStatus = true;
            for (const file of this.app.vault.getMarkdownFiles()) {
                try {
                    const lines = (await this.app.vault.read(file)).split("\n");
                    let updated = false;
                    for (let i = 0; i < lines.length; i++) {
                        let line = lines[i];
                        const parsed = parseTaskLine(line);
                        if (parsed && parsed.didaId === task.didaId) {
                            lines[i] = formatTaskLine(line, { title: newTitle }, this.t("common.untitledTask"));
                            updated = updated || lines[i] !== line;
                        }
                    }
                    if (updated) {
                        await this.app.vault.modify(file, lines.join("\n"));
                    }
                } catch (e) { }
            }
        } catch (e) { }
        finally {
            this.plugin._isUpdatingNativeTaskStatus = false;
        }
    }

    async updateNativeTaskStatus(task: DidaTask, completed: boolean) {
        try {
            this.plugin._isUpdatingNativeTaskStatus = true;
            for (const file of this.app.vault.getMarkdownFiles()) {
                try {
                    const lines = (await this.app.vault.read(file)).split("\n");
                    let updated = false;
                    for (let i = 0; i < lines.length; i++) {
                        const line = lines[i];
                        const parsed = parseTaskLine(line);
                        if (parsed && parsed.didaId === task.didaId) {
                            lines[i] = formatTaskLine(line, { checkbox: completed ? "x" : " " }, this.t("common.untitledTask"));
                            updated = updated || lines[i] !== line;
                            continue;
                        }
                        if (line.includes(`[🔗Dida](obsidian://dida-task?didaId=${task.didaId})`)) {
                            const indentMatch = line.match(/^(\s*)/);
                            const taskMatch = line.match(/^(\s*)-\s*\[[ x]\]\s*(.*)/);
                            if (taskMatch) {
                                const indent = indentMatch ? indentMatch[1] : "";
                                const rest = taskMatch[2];
                                const newLine = completed ? `${indent}- [x] ${rest}` : `${indent}- [ ] ${rest}`;
                                lines[i] = newLine;
                                updated = true;
                            }
                        }
                    }
                    if (updated) {
                        await this.app.vault.modify(file, lines.join("\n"));
                    }
                } catch (e) { }
            }
        } catch (e) { }
        finally {
            this.plugin._isUpdatingNativeTaskStatus = false;
        }
    }

    async updateSubtask(taskIndex: number, itemIndex: number, item: any) {
        const task = this.plugin.settings.tasks[taskIndex];
        if (task && task.items) {
            task.items[itemIndex] = item;
            if (task.items.length > 0) {
                if (task.content && !task.desc) task.desc = task.content;
                else if (task.desc && !task.content) task.content = task.desc;
            }
            task.updatedAt = new Date().toISOString();
            await this.plugin.saveSettings();
            setTimeout(() => {
                this.syncTaskToDidaListInBackground(task);
            }, 0);
        }
    }

    async updateTaskSubtasks(taskIndex: number, items: any[]) {
        const task = this.plugin.settings.tasks[taskIndex];
        if (task) {
            task.items = items;
            if (items && items.length > 0) {
                if (task.content && !task.desc) task.desc = task.content;
                else if (task.desc && !task.content) task.content = task.desc;
            }
            task.updatedAt = new Date().toISOString();
            await this.plugin.saveSettings();
            setTimeout(() => {
                this.syncTaskToDidaListInBackground(task);
            }, 0);
        }
    }

    async updateTaskSubtasksImmediate(taskIndex: number, items: any[]) {
        const task = this.plugin.settings.tasks[taskIndex];
        if (task) {
            task.items = items;
            if (items && items.length > 0) {
                if (task.content && !task.desc) task.desc = task.content;
                else if (task.desc && !task.content) task.content = task.desc;
            }
            task.updatedAt = new Date().toISOString();
            await this.plugin.saveSettings();
            await this.syncTaskToDidaListInBackground(task);
        }
    }

    async syncTaskToDidaListInBackground(task: DidaTask) {
        if (this.plugin.settings.accessToken && task.didaId) {
            try {
                await this.plugin.updateTaskInDidaList(task);
            } catch (e) { }
        }
    }

    updateTaskRowSubtaskCount(taskItem: HTMLElement, task: any) {
        const existing = taskItem.querySelector(".dida-subtask-count") as HTMLSpanElement | null;
        if (task.items && task.items.length > 0) {
            const completedItems = task.items.filter((i: any) => i.status === 1).length;
            const span = existing || document.createElement("span");
            span.className = "dida-subtask-count";
            setTextWithIcon(span, `${completedItems}/${task.items.length}`, "list-todo");
            span.addClass("dida-task-count-base", "dida-task-count-sub");
            span.title = this.t("timeline.checkItemsHint");
            span.onclick = () => this.toggleTaskDetails(taskItem, task, "check-items-tab");
            if (!existing) taskItem.querySelector(".dida-task-left-content")?.appendChild(span);
        } else if (existing) {
            existing.remove();
        }
    }

    updateTaskRowChildCount(taskItem: HTMLElement, task: any) {
        const existing = taskItem.querySelector(".dida-child-task-count") as HTMLSpanElement | null;
        const childTasks = this.getTaskChildTasks(task);
        if (childTasks.length > 0) {
            const completedChilds = childTasks.filter(t => t.status === 2).length;
            const span = existing || document.createElement("span");
            span.className = "dida-child-task-count";
            span.addClass("dida-task-count-base", "dida-task-count-child");
            const collapsed = resolveDidaTaskCollapsedState(task, childTasks.length, this.plugin.settings.childTaskCollapsedStates);
            this.renderChildCountControl(span, completedChilds, childTasks.length, collapsed, true);
            span.title = collapsed ? this.t("taskView.expandSubtasks") : this.t("taskView.collapseSubtasks");
            span.onclick = async (event) => {
                event.stopPropagation();
                await this.toggleTaskChildrenCollapsed(task);
            };
            span.setAttribute("aria-expanded", collapsed ? "false" : "true");
            if (!existing) taskItem.querySelector(".dida-task-left-content")?.appendChild(span);
        } else if (existing) {
            existing.remove();
        }
    }

    updateTaskRowRepeatRule(taskItem: HTMLElement | any, task?: any) {
        const targetTask = task || taskItem;
        let targetItem: HTMLElement | null = null;
        if (taskItem instanceof HTMLElement) targetItem = taskItem;
        else if (targetTask?.id) {
            const el = this.containerEl.querySelector(`[data-task-id="${targetTask.id}"]`);
            targetItem = el ? el.closest(".dida-task-item") as HTMLElement : null;
        }
        if (!targetItem) return;
        const existing = targetItem.querySelector(".dida-task-repeat-rule");
        if (targetTask.repeatFlag && targetTask.repeatFlag.trim() !== "") {
            const repeatRule = translateRepeatFlag(targetTask.repeatFlag, this.getLanguage());
            if (repeatRule) {
                if (existing) {
                    setTextWithIcon(existing as HTMLElement, repeatRule.label, repeatRule.icon, { textFirst: true });
                } else {
                    const div = document.createElement("div");
                    div.className = "dida-task-repeat-rule";
                    setTextWithIcon(div, repeatRule.label, repeatRule.icon, { textFirst: true });
                    targetItem.appendChild(div);
                }
            }
        } else if (existing) {
            existing.remove();
        }
    }

    // ==================== Drag Task to Markdown ====================

    _enableTaskDragToMarkdown(element: HTMLElement, task: DidaTask) {
        if (!element || !task) return;
        if (!task.didaId) return;
        if (element.dataset && element.dataset.didaDragBound === "1") return;
        element.setAttribute("draggable", "true");
        if (element.dataset) element.dataset.didaDragBound = "1";
        element.addEventListener("dragstart", (e: DragEvent) => {
            try {
                const payload = this._buildDidaTaskDragPayload(task);
                if (payload && e.dataTransfer) {
                    e.dataTransfer.setData("text/plain", payload);
                    e.dataTransfer.effectAllowed = "copyMove";
                    element.classList.add("dida-task-dragging");
                    e.stopPropagation();
                }
            } catch (err) { }
        });
        element.addEventListener("dragend", () => {
            element.classList.remove("dida-task-dragging");
            setTimeout(() => {
                this._collapseActiveMarkdownEditorSelectionAfterSidebarTaskDrop();
            }, 0);
        });
    }

    _buildDidaTaskDragPayload(task: DidaTask): string {
        if (!task || !task.didaId) return "";
        return buildDidaTaskDragPayload(task, this.plugin.settings.tasks || [], "", this.t("common.untitledTask"));
    }

    _collapseActiveMarkdownEditorSelectionAfterSidebarTaskDrop() {
        try {
            const leaves = this.plugin.app.workspace.getLeavesOfType("markdown");
            for (const leaf of leaves) {
                const view = leaf.view;
                if (view && (view as any).editor) {
                    const editor = (view as any).editor as any;
                    if (editor && editor.cm && editor.cm.doc) {
                        const sel = editor.cm.doc.selection;
                        if (!sel.empty()) {
                            editor.cm.dispatch({
                                selection: { anchor: sel.anchor },
                                scrollIntoView: true
                            });
                        }
                    }
                }
            }
        } catch { }
    }

}
