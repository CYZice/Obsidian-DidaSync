import { layoutDay, clampMinutes, dateAtMinutes, getTimeGridDay, getTimeGridInterval, getTimeGridRange, gridStartMinutes, isAllDayTimeGridTask, roundDateUpToStep, snapDuration, snapMinutes, taskBelongsToTimeGridDate, TIME_GRID_STEP_MINUTES } from "../src/timeGrid";

function assertEqual(actual: unknown, expected: unknown, message: string) {
    if (actual !== expected) throw new Error(`${message}: expected ${expected}, got ${actual}`);
}

assertEqual(TIME_GRID_STEP_MINUTES, 15, "grid step");
assertEqual(snapMinutes(7), 0, "nearest lower slot");
assertEqual(snapMinutes(8), 15, "nearest upper slot");
assertEqual(snapMinutes(52, "floor"), 45, "floor slot");
assertEqual(snapMinutes(52, "ceil"), 60, "ceil slot");
assertEqual(snapMinutes(1433), 1440, "end-of-day boundary");
assertEqual(snapDuration(1), 15, "minimum duration");
assertEqual(snapDuration(52), 45, "duration normalization");
assertEqual(clampMinutes(-15), 0, "lower clamp");
assertEqual(clampMinutes(1455), 1440, "upper clamp");
assertEqual(gridStartMinutes(1432.5), 1425, "last grid start slot");
assertEqual(gridStartMinutes(1440), 1425, "grid bottom does not wrap to midnight");

const base = new Date(2026, 5, 23, 12, 30);
const nextDay = dateAtMinutes(base, 1485);
assertEqual(nextDay.getDate(), 24, "cross-midnight date");
assertEqual(nextDay.getHours(), 0, "cross-midnight hour");
assertEqual(nextDay.getMinutes(), 45, "cross-midnight minute");

const roundedMidnight = roundDateUpToStep(new Date(2026, 5, 23, 23, 52, 30));
assertEqual(roundedMidnight.getDate(), 24, "rounded date advances at midnight");
assertEqual(roundedMidnight.getHours(), 0, "rounded midnight hour");
assertEqual(roundedMidnight.getMinutes(), 0, "rounded midnight minute");

const gridDate = new Date(2026, 5, 23);
const range = getTimeGridRange(gridDate, 6);
assertEqual(range.start.getDate(), 23, "grid starts on selected date");
assertEqual(range.start.getHours(), 6, "grid start hour");
assertEqual(range.end.getDate(), 24, "grid ends on next date");
assertEqual(range.end.getHours(), 6, "grid end hour");

assertEqual(getTimeGridDay(new Date(2026, 5, 24, 2), 6).getDate(), 23, "early morning belongs to previous grid day");
assertEqual(getTimeGridDay(new Date(2026, 5, 24, 6), 6).getDate(), 24, "grid start belongs to current grid day");

const earlyMorningTask = {
    startDate: new Date(2026, 5, 24, 2).toISOString(),
    dueDate: new Date(2026, 5, 24, 3).toISOString(),
    isAllDay: false
};
assertEqual(taskBelongsToTimeGridDate(earlyMorningTask, gridDate, 6), true, "cross-midnight task remains in originating grid");
assertEqual(taskBelongsToTimeGridDate(earlyMorningTask, new Date(2026, 5, 24), 6), false, "cross-midnight task is not duplicated in next grid");

const allDayTask = {
    startDate: new Date(2026, 5, 24, 0).toISOString(),
    dueDate: new Date(2026, 5, 24, 0).toISOString(),
    isAllDay: true
};
assertEqual(isAllDayTimeGridTask(allDayTask), true, "explicit all-day task without special due-date handling");
assertEqual(taskBelongsToTimeGridDate(allDayTask, gridDate, 6), false, "all-day task is not assigned to previous grid");
assertEqual(taskBelongsToTimeGridDate(allDayTask, new Date(2026, 5, 24), 6), true, "all-day task stays on calendar date");

const yearEndRange = getTimeGridRange(new Date(2026, 11, 31), 6);
assertEqual(yearEndRange.end.getFullYear(), 2027, "grid range crosses year boundary");
assertEqual(yearEndRange.end.getMonth(), 0, "year boundary month");
assertEqual(yearEndRange.end.getDate(), 1, "year boundary date");

const at = (hour: number, minute = 0) => new Date(2026, 5, 23, hour, minute).toISOString();
const meeting = { startDate: at(9), dueDate: at(10) };
const deadline = { dueDate: at(10) };
const compact = layoutDay([meeting, meeting, meeting, deadline], 8, 2, 24);
assertEqual(compact.length, 3, "overlaps fit visible lanes");
assertEqual(compact[0].columns, 2, "two columns for concurrent tasks");
assertEqual(compact[1].tasks.length, 2, "overflow stays accessible in last column");
assertEqual(compact[2].columns, 1, "adjacent deadline uses full width");
assertEqual(compact[2].start, 120, "due-only task positioned by deadline");
assertEqual(compact[2].end, 144, "minimum visual duration");
assertEqual(layoutDay([deadline, { dueDate: at(10, 15) }], 8, 1, 24)[0].tasks.length, 2, "short blocks do not cover each other");
assertEqual(layoutDay([{ startDate: at(23), dueDate: at(25) }], 0, 2, 24)[0].end, 1440, "clip overnight interval");
assertEqual(layoutDay([{ startDate: at(1), dueDate: at(1) }], 8, 2, 24)[0].start, 1020, "next-day instant");

const crossing = { startDate: at(23), dueDate: at(34), isAllDay: false };
const tomorrow = new Date(2026, 5, 24);
assertEqual(taskBelongsToTimeGridDate(crossing, tomorrow, 8), true, "continuing task appears in the next grid");
const continuation = layoutDay([crossing], 8, 2, 24, tomorrow)[0];
assertEqual(continuation.start, 0, "continuation clips to grid start");
assertEqual(continuation.end, 120, "continuation keeps actual end time");
assertEqual(taskBelongsToTimeGridDate({ ...crossing, dueDate: at(32) }, tomorrow, 8), false, "half-open ranges do not double count a boundary");

const previousTz = process.env.TZ;
try {
    process.env.TZ = "America/New_York";
    for (const day of [new Date(2026, 2, 8), new Date(2026, 10, 1)]) {
        const task = { startDate: dateAtMinutes(day, 540).toISOString(), dueDate: dateAtMinutes(day, 600).toISOString() };
        const interval = getTimeGridInterval(task, day, 0);
        assertEqual(interval?.start, 540, "09:00 sits on the 09:00 line on a DST transition");
        assertEqual(interval?.end, 600, "10:00 sits on the 10:00 line on a DST transition");
    }
    const springGrid = getTimeGridRange(new Date(2026, 2, 8), 2);
    assertEqual(springGrid.end.getHours(), 2, "a skipped start hour does not shift the next day's cutoff");
} finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
}
console.log("timeGrid tests passed");
