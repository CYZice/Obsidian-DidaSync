export const TIME_GRID_STEP_MINUTES = 15;
export const MIN_TIME_BLOCK_MINUTES = TIME_GRID_STEP_MINUTES;

export function snapMinutes(minutes: number, mode: "nearest" | "ceil" | "floor" = "nearest"): number {
    const ratio = minutes / TIME_GRID_STEP_MINUTES;
    const rounded = mode === "ceil" ? Math.ceil(ratio) : mode === "floor" ? Math.floor(ratio) : Math.round(ratio);
    return rounded * TIME_GRID_STEP_MINUTES;
}

export function snapDuration(minutes: number): number {
    return Math.max(MIN_TIME_BLOCK_MINUTES, snapMinutes(minutes));
}

export function clampMinutes(minutes: number, minimum: number = 0, maximum: number = 1440): number {
    return Math.max(minimum, Math.min(maximum, minutes));
}

export function gridStartMinutes(relativeMinutes: number, startHour: number = 0): number {
    const latestStart = 1440 - TIME_GRID_STEP_MINUTES;
    return startHour * 60 + clampMinutes(snapMinutes(relativeMinutes), 0, latestStart);
}

export function dateAtMinutes(baseDate: Date, minutes: number): Date {
    const result = new Date(baseDate);
    result.setHours(0, minutes, 0, 0);
    return result;
}

export function roundDateUpToStep(date: Date): Date {
    const result = new Date(date);
    const hasPartialMinute = result.getSeconds() !== 0 || result.getMilliseconds() !== 0;
    const remainder = result.getMinutes() % TIME_GRID_STEP_MINUTES;
    const delta = remainder === 0 && !hasPartialMinute ? 0 : TIME_GRID_STEP_MINUTES - remainder;
    result.setSeconds(0, 0);
    result.setMinutes(result.getMinutes() + delta);
    return result;
}

export interface TimeGridTaskLike {
    parentId?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
    isAllDay?: boolean;
}

export interface GridSlot<T> {
    tasks: T[];
    start: number;
    end: number;
    column: number;
    columns: number;
}

/** Positions are minutes from the first grid hour. Minimum readable height is visual only. */
export function layoutDay<T extends TimeGridTaskLike>(tasks: T[], startHour: number, capacity: number, minMinutes: number, gridDate?: Date) {
    const slots: GridSlot<T>[] = [];
    for (const task of tasks) {
        const from = new Date(task.startDate || task.dueDate!);
        const to = new Date(task.dueDate || task.startDate!);
        const duration = Math.max(0, (to.getTime() - from.getTime()) / 60000);
        if (!Number.isFinite(duration)) continue;
        const start = ((from.getHours() - startHour) * 60 + from.getMinutes() + 1440) % 1440;
        const interval = gridDate ? getTimeGridInterval(task, gridDate, startHour) : { start, end: start + duration };
        if (!interval) continue;
        slots.push({ tasks: [task], start: interval.start, end: Math.min(1440, Math.max(interval.start + minMinutes, interval.end)), column: 0, columns: 1 });
    }
    slots.sort((a, b) => a.start - b.start || b.end - a.end);
    const output: GridSlot<T>[] = [];
    const lanes: GridSlot<T>[] = [];
    let first = 0;
    let clusterEnd = 0;
    const finish = () => {
        for (let i = first; i < output.length; i++) output[i].columns = lanes.length;
        first = output.length;
        lanes.length = 0;
    };
    for (const slot of slots) {
        if (slot.start >= clusterEnd) finish();
        clusterEnd = Math.max(clusterEnd, slot.end);
        const free = lanes.findIndex(lane => lane.end <= slot.start);
        slot.column = free < 0 ? lanes.length : free;
        if (slot.column >= capacity) {
            // Fold only simultaneous tasks in the last visible lane.
            const group = lanes[capacity - 1];
            group.tasks.push(slot.tasks[0]);
            group.end = Math.max(group.end, slot.end);
        } else {
            lanes[slot.column] = slot;
            output.push(slot);
        }
    }
    finish();
    return output;
}

export function getTimeGridRange(gridDate: Date, startHour: number): { start: Date; end: Date } {
    return { start: dateAtMinutes(gridDate, startHour * 60), end: dateAtMinutes(gridDate, (startHour + 24) * 60) };
}

function localDateIndex(date: Date): number {
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

export function calendarDayOffset(from: Date, to: Date): number {
    return localDateIndex(to) - localDateIndex(from);
}

export function getTimeGridDay(date: Date, startHour: number): Date {
    const gridDay = new Date(date);
    if (gridDay.getHours() < startHour) gridDay.setDate(gridDay.getDate() - 1);
    gridDay.setHours(0, 0, 0, 0);
    return gridDay;
}

export function isAllDayTimeGridTask(task: TimeGridTaskLike): boolean {
    if (typeof task.isAllDay === "boolean") return task.isAllDay;
    if (!task.dueDate) return false;
    const dueDate = new Date(task.dueDate);
    return !isNaN(dueDate.getTime()) && dueDate.getHours() === 0 && dueDate.getMinutes() === 0;
}

// 子任务同样按自己的日期/时间归入时间段网格，是否显示由调用方决定（父任务折叠时隐藏）。
export function taskBelongsToTimeGridDate(task: TimeGridTaskLike, gridDate: Date, startHour: number): boolean {
    const taskDateValue = task.startDate || task.dueDate;
    if (!taskDateValue) return false;
    const taskDate = new Date(taskDateValue);
    if (isNaN(taskDate.getTime())) return false;

    if (isAllDayTimeGridTask(task)) {
        const taskDay = new Date(taskDate);
        const targetDay = new Date(gridDate);
        taskDay.setHours(0, 0, 0, 0);
        targetDay.setHours(0, 0, 0, 0);
        return taskDay.getTime() === targetDay.getTime();
    }

    return getTimeGridInterval(task, gridDate, startHour) !== null;
}

export function getTimeGridInterval(task: TimeGridTaskLike, gridDate: Date, startHour: number) {
    const value = task.startDate || task.dueDate;
    if (!value) return null;
    const from = +new Date(value);
    const due = +new Date(task.dueDate || value);
    if (!Number.isFinite(from) || !Number.isFinite(due)) return null;
    const to = Math.max(from, due);
    const { start, end } = getTimeGridRange(gridDate, startHour);
    if (from >= +end || to < +start || (to === +start && from < to)) return null;
    const minutes = (timestamp: number) => {
        const date = new Date(timestamp);
        return calendarDayOffset(gridDate, date) * 1440
            + (date.getHours() - startHour) * 60 + date.getMinutes()
            + date.getSeconds() / 60 + date.getMilliseconds() / 60000;
    };
    const displayStart = minutes(Math.max(from, +start));
    const displayEnd = to >= +end ? 1440 : minutes(to);
    return { start: displayStart, end: Math.max(displayStart, displayEnd) };
}
