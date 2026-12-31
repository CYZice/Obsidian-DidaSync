import { formatDateOnly, getTaskNoteWeekRange, TaskNoteSyncRangeType } from "./taskNotePath";

export const DIDASYNC_BLOCK_START_MARKER = "<!-- didasync:start -->";
export const DIDASYNC_BLOCK_END_MARKER = "<!-- didasync:end -->";

export interface DidaSyncBlockConfig {
    range: string;
    projects: string[];
    excludedIds?: string[];
    blockId?: string;
    includeCompleted?: boolean;
    tags?: string[];
    titleContains?: string;
    titleRegex?: string;
}

export interface DidaSyncBlockWriteOptions {
    header: string;
    config: DidaSyncBlockConfig;
    isCallout?: boolean;
}

export interface DidaSyncBlockRange {
    type: TaskNoteSyncRangeType | "all";
    startDate: string;
    endDate: string;
}

export interface ParsedDidaSyncBlock {
    lineIndex: number;
    isCallout: boolean;
    config: DidaSyncBlockConfig;
    range: DidaSyncBlockRange;
    projectKeys: string[];
    startMarkerIndex: number;
    endMarkerIndex: number;
    insertIndex: number;
    endIndex: number;
    hiddenConfig: boolean;
    error?: string;
}

function hiddenConfig(lines: string[], i: number): string | undefined {
    const header = lines[i]?.trim();
    if (!header || /^(?:> ?)?<!--/.test(header)) return;
    const next = lines[i + 1] || "";
    if (header.startsWith(">") !== next.startsWith(">")) return;
    return next.match(/^(?:> ?)?<!-- didasync:config (.*) -->\s*$/)?.[1];
}

export function parseDidaSyncBlocks(lines: string[], targetHeader?: string, weekStart: "monday" | "sunday" = "monday"): ParsedDidaSyncBlock[] {
    const blocks: ParsedDidaSyncBlock[] = [];
    const headers = getDidaSyncCandidateHeaders(targetHeader);
    let fence = "";
    for (let i = 0; i < lines.length; i++) {
        const marker = lines[i].match(/^\s*(?:>\s*)*(`{3,}|~{3,})/);
        if (fence) {
            if (marker?.[1].startsWith(fence) && !lines[i].slice(marker[0].length).trim()) fence = "";
            continue;
        }
        if (marker) {
            fence = marker[1];
            continue;
        }
        const hidden = hiddenConfig(lines, i);
        const declaration = hidden !== undefined
            ? { configText: hidden, isCallout: lines[i].trimStart().startsWith(">") }
            : extractDidaSyncConfigText(lines[i], headers);
        if (!declaration) continue;

        const parsed = parseDidaSyncBlockConfig(declaration.configText, weekStart);
        const configLine = hidden !== undefined ? i + 1 : i;
        const markers = findManagedMarkerRange(lines, configLine, declaration.isCallout, headers);
        const broken = (markers.startMarkerIndex < 0) !== (markers.endMarkerIndex < 0);
        blocks.push({
            lineIndex: i,
            isCallout: declaration.isCallout,
            hiddenConfig: hidden !== undefined,
            ...parsed,
            ...markers,
            error: broken ? "Incomplete didasync markers" : parsed.error
        });
    }
    return blocks;
}

export function taskLinkId(line: string): string | undefined {
    return line.match(/obsidian:\/\/dida-task\?didaId=([^)&\s]+)/)?.[1];
}

/** Keep offsets intact so an edit can be applied to the original Markdown. */
export function maskMarkdownCode(content: string): string {
    const lines = content.split("\n");
    let fence = "";
    let start = 0;
    const maskSpans = (end: number) => {
        const text = lines.slice(start, end).join("\n");
        const runs = [...text.matchAll(/`+/g)];
        const nextRun: Array<number | undefined> = [];
        const lastByLength = new Map<number, number>();
        for (let i = runs.length - 1; i >= 0; i--) {
            const length = runs[i][0].length;
            nextRun[i] = lastByLength.get(length);
            lastByLength.set(length, i);
        }
        const parts: string[] = [];
        let copied = 0;
        for (let i = 0; i < runs.length; i++) {
            const open = runs[i];
            const close = nextRun[i];
            if (close === undefined) continue;
            const next = runs[close].index! + open[0].length;
            parts.push(text.slice(copied, open.index), text.slice(open.index, next).replace(/[^\r\n]/g, " "));
            copied = next;
            i = close;
        }
        if (copied) {
            parts.push(text.slice(copied));
            parts.join("").split("\n").forEach((line, index) => { lines[start + index] = line; });
        }
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const marker = line.match(/^\s*(?:>\s*)*(`{3,}|~{3,})/);
        if (fence || marker) {
            if (!fence) {
                maskSpans(i);
                fence = marker![1];
            } else if (marker?.[1].startsWith(fence) && !line.slice(marker[0].length).trim()) {
                fence = "";
                start = i + 1;
            }
            lines[i] = line.replace(/[^\r]/g, " ");
        } else if (!line.replace(/>/g, "").trim()) {
            maskSpans(i);
            start = i + 1;
        }
    }
    if (!fence) maskSpans(lines.length);
    return lines.join("\n");
}

// Only rows recorded by the last refresh belong to the filter. A pasted
// checkbox between the markers is still the user's, even if it has a link.
export function collectBlockRows(lines: string[], block: ParsedDidaSyncBlock) {
    const { startMarkerIndex: start, endMarkerIndex: end, isCallout } = block;
    const manualIds = new Set<string>();
    const keep: string[] = [];
    const owned = new Set<string>();
    const ownedLines = new Set<number>();
    const metadata = start >= 0 && start + 1 < end
        ? unquoteManagedLine(lines[start + 1], isCallout).match(/^<!-- didasync:generated (.*?) -->$/)
        : null;
    const previous = new Set(metadata?.[1].split(" ").filter(Boolean));
    for (let i = block.insertIndex; i < block.endIndex; i++) {
        const row = unquoteManagedLine(lines[i], isCallout);
        const id = taskLinkId(row);
        if (start >= 0 && i > start && i < end) {
            if (i === start + 1 && metadata) continue;
            if (!metadata && !block.hiddenConfig && /^- \[ \] (No pending tasks|无待办任务)$/.test(row)) continue;
            if (/^### \d{4}-\d{2}-\d{2}$/.test(row)) {
                const nextId = taskLinkId(lines[i + 1]);
                if (nextId && (metadata ? previous.has(nextId) : !block.hiddenConfig)) continue;
            }
            if (id && /^- \[[ xX]\] /.test(row) && !owned.has(id) && (metadata ? previous.has(id) : !block.hiddenConfig)) {
                owned.add(id);
                ownedLines.add(i);
                continue;
            }
            keep.push(lines[i]);
        }
        if (id) manualIds.add(id);
    }
    return { manualIds, keep, owned, ownedLines };
}

// Filter results are references, not user-created links. When a task leaves
// a rolling date range it must not become a local deletion candidate.
export function splitTaskLinks(content: string, header: string) {
    const generated = new Set<string>();
    if (!content.includes(DIDASYNC_BLOCK_START_MARKER)) return { manualContent: content, generated };
    const lines = content.split(/\r?\n/);
    for (const block of parseDidaSyncBlocks(lines, header)) {
        if (block.error) continue;
        const rows = collectBlockRows(lines, block);
        for (const id of rows.owned) generated.add(id);
        for (const index of rows.ownedLines) lines[index] = "";
    }
    return { manualContent: lines.join("\n"), generated };
}

export function generatedMarker(ids: string[], isCallout: boolean) {
    return quoteManagedLine("<!-- didasync:generated " + ids.join(" ") + " -->", isCallout);
}

export function refreshBlockRows(lines: string[], block: ParsedDidaSyncBlock, generated: string[], keep: string[]) {
    const ids = generated.map(taskLinkId).filter(Boolean);
    const metadata = generatedMarker(ids, block.isCallout);
    const next = replaceDidaSyncBlockContent(lines, block, [metadata, ...generated]);
    const after = (block.startMarkerIndex < 0 ? block.insertIndex : block.startMarkerIndex) + generated.length + 3;
    next.splice(after, 0, ...keep);
    return next;
}

export function replaceDidaSyncBlockContent(
    lines: string[],
    block: ParsedDidaSyncBlock,
    generatedLines: string[]
): string[] {
    const replacement = [
        quoteManagedLine(DIDASYNC_BLOCK_START_MARKER, block.isCallout),
        ...generatedLines,
        quoteManagedLine(DIDASYNC_BLOCK_END_MARKER, block.isCallout)
    ];

    if (block.startMarkerIndex !== -1 && block.endMarkerIndex !== -1 && block.endMarkerIndex >= block.startMarkerIndex) {
        return [
            ...lines.slice(0, block.startMarkerIndex),
            ...replacement,
            ...lines.slice(block.endMarkerIndex + 1)
        ];
    }

    return [
        ...lines.slice(0, block.insertIndex),
        ...replacement,
        ...lines.slice(block.insertIndex)
    ];
}

export function serializeDidaSyncBlockConfig(config: DidaSyncBlockConfig): string {
    const payload: any = { range: (config.range || "").trim() };
    if (config.blockId) payload.blockId = config.blockId;
    if (config.excludedIds?.length) payload.excludedIds = config.excludedIds;
    const projects = Array.isArray(config.projects)
        ? config.projects.map((project) => project.trim()).filter(Boolean)
        : [];
    if (config.includeCompleted === false) payload.includeCompleted = false;
    if (projects.length > 0) payload.projects = projects;
    if (config.tags?.length) payload.tags = config.tags;
    if (config.titleContains) payload.titleContains = config.titleContains;
    if (config.titleRegex) payload.titleRegex = config.titleRegex;
    return JSON.stringify(payload);
}

export function buildDidaSyncBlockDeclaration(header: string, config: DidaSyncBlockConfig): string {
    const json = serializeDidaSyncBlockConfig(config).replace(/--/g, "\\u002d\\u002d");
    const comment = quoteManagedLine("<!-- didasync:config " + json + " -->", header.trim().startsWith(">"));
    return header.trim() + "\n" + comment;
}

export function replaceDidaSyncBlockDeclaration(
    lines: string[],
    block: ParsedDidaSyncBlock,
    header: string,
    config: DidaSyncBlockConfig
): string[] {
    const next = [...lines];
    const nextIsCallout = header.trim().startsWith(">");
    const legacyOwned = !block.hiddenConfig && block.startMarkerIndex >= 0 && block.endMarkerIndex >= 0 &&
        !unquoteManagedLine(lines[block.startMarkerIndex + 1], block.isCallout).startsWith("<!-- didasync:generated ")
        ? collectBlockRows(lines, block).owned
        : undefined;
    if (
        block.isCallout !== nextIsCallout &&
        block.startMarkerIndex !== -1 &&
        block.endMarkerIndex !== -1 &&
        block.endMarkerIndex >= block.startMarkerIndex
    ) {
        for (let i = block.startMarkerIndex; i <= block.endMarkerIndex; i++) {
            next[i] = quoteManagedLine(unquoteManagedLine(next[i], block.isCallout), nextIsCallout);
        }
    }
    if (legacyOwned?.size) {
        next.splice(block.startMarkerIndex + 1, 0, generatedMarker([...legacyOwned], nextIsCallout));
    }
    next.splice(block.lineIndex, block.hiddenConfig ? 2 : 1, ...buildDidaSyncBlockDeclaration(header, config).split("\n"));
    return next;
}

export function insertDidaSyncBlock(
    lines: string[],
    index: number,
    options: DidaSyncBlockWriteOptions
): string[] {
    const boundedIndex = Math.max(0, Math.min(index, lines.length));
    const header = options.header.trim();
    const isCallout = options.isCallout ?? header.startsWith(">");
    const blockLines = [
        ...buildDidaSyncBlockDeclaration(header, options.config).split("\n"),
        quoteManagedLine(DIDASYNC_BLOCK_START_MARKER, isCallout),
        quoteManagedLine(DIDASYNC_BLOCK_END_MARKER, isCallout)
    ];
    return [
        ...lines.slice(0, boundedIndex),
        ...blockLines,
        ...lines.slice(boundedIndex)
    ];
}

export function extractDidaSyncConfigText(
    line: string,
    headers: string[] = getDidaSyncCandidateHeaders()
): { configText: string; isCallout: boolean } | null {
    for (const header of headers) {
        const normalizedHeader = header.trim();
        if (!normalizedHeader || !line.trimStart().startsWith(normalizedHeader)) continue;

        const rest = line.trimStart().slice(normalizedHeader.length).trim();
        if (!rest.startsWith("{")) continue;
        return {
            configText: rest,
            isCallout: normalizedHeader.startsWith(">")
        };
    }
    return null;
}

export function parseDidaSyncBlockConfig(configText: string, weekStart: "monday" | "sunday" = "monday"): {
    config: DidaSyncBlockConfig;
    range: DidaSyncBlockRange;
    projectKeys: string[];
    error?: string;
} {
    let raw: any;
    try {
        raw = JSON.parse(configText);
    } catch {
        return invalidConfig("Invalid didasync JSON");
    }

    const rangeText = typeof raw?.range === "string" ? raw.range.trim() : "";
    const range = rangeText === "note" ? { type: "day" as const, startDate: "", endDate: "" } : parseDidaSyncRange(rangeText, weekStart);
    if (!range) return invalidConfig("Invalid didasync range");

    if (raw.tags !== undefined && (!Array.isArray(raw.tags) || raw.tags.some((tag: unknown) => typeof tag !== "string" || !tag.trim()))) {
        return invalidConfig("Invalid tags");
    }
    if (raw.task_name !== undefined && raw.titleRegex !== undefined) return invalidConfig("Conflicting title filters");
    const titleRegex = raw.task_name !== undefined ? raw.task_name : raw.titleRegex;
    if ((titleRegex !== undefined && typeof titleRegex !== "string") ||
        (raw.titleContains !== undefined && typeof raw.titleContains !== "string") ||
        (raw.titleContains && titleRegex)) return invalidConfig("Invalid title filter");
    if (titleRegex) {
        try { new RegExp(titleRegex, "i"); }
        catch { return invalidConfig("Invalid title regex"); }
    }
    const projects = Array.isArray(raw?.projects)
        ? raw.projects.filter((project: unknown): project is string => typeof project === "string" && project.trim() !== "").map((project: string) => project.trim())
        : [];

    return {
        config: {
            range: rangeText,
            ...(typeof raw.blockId === "string" && raw.blockId ? { blockId: raw.blockId } : {}),
            ...(Array.isArray(raw.excludedIds) ? { excludedIds: raw.excludedIds.filter((id: unknown) => typeof id === "string") } : {}),
            projects,
            ...(raw.tags?.length ? { tags: raw.tags.map((tag: string) => tag.trim()) } : {}),
            ...(raw.titleContains ? { titleContains: raw.titleContains } : {}),
            ...(titleRegex ? { titleRegex } : {}),
            ...(range.type === "all" || raw.includeCompleted === false ? { includeCompleted: false } : {})
        },
        range,
        projectKeys: projects.map((project) => normalizeProjectKey(project))
    };
}

export function parseDidaSyncRange(value: string, weekStart: "monday" | "sunday" = "monday"): DidaSyncBlockRange | null {
    if (value === "all") return { type: "all", startDate: "", endDate: "" };
    if (value === "today" || value === "week") {
        const today = formatDateOnly(new Date());
        return value === "today" ? { type: "day", startDate: today, endDate: today }
            : { type: "week", ...getTaskNoteWeekRange(today, weekStart) };
    }
    const trimmed = (value || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed) && isValidDateOnly(trimmed)) {
        return { type: "day", startDate: trimmed, endDate: trimmed };
    }

    const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})$/);
    if (!match) return null;

    const start = match[1];
    const end = match[2];
    if (!isValidDateOnly(start) || !isValidDateOnly(end)) return null;
    return start <= end
        ? { type: "custom", startDate: start, endDate: end }
        : { type: "custom", startDate: end, endDate: start };
}

export function quoteCalloutLine(content: string): string {
    return content ? `> ${content}` : ">";
}

export function quoteManagedLine(content: string, isCallout: boolean): string {
    if (!isCallout) return content;
    return quoteCalloutLine(content);
}

function findManagedMarkerRange(lines: string[], configLineIndex: number, isCallout: boolean, headers: string[]): {
    startMarkerIndex: number;
    endMarkerIndex: number;
    insertIndex: number;
    endIndex: number;
} {
    const blockEnd = findDidaSyncBlockEnd(lines, configLineIndex, isCallout, headers);
    let startMarkerIndex = -1;
    let endMarkerIndex = -1;

    for (let i = configLineIndex + 1; i < blockEnd; i++) {
        const content = unquoteManagedLine(lines[i], isCallout).trim();
        if (content === DIDASYNC_BLOCK_START_MARKER) startMarkerIndex = i;
        if (content === DIDASYNC_BLOCK_END_MARKER) {
            endMarkerIndex = i;
            break;
        }
    }

    return {
        startMarkerIndex,
        endMarkerIndex,
        endIndex: blockEnd,
        insertIndex: configLineIndex + 1
    };
}

function findDidaSyncBlockEnd(lines: string[], configLineIndex: number, isCallout: boolean, headers: string[]): number {
    for (let i = configLineIndex + 1; i < lines.length; i++) {
        if (hiddenConfig(lines, i) !== undefined || extractDidaSyncConfigText(lines[i], headers) !== null) return i;
        const trimmed = lines[i].trim();
        if (isCallout && (!trimmed.startsWith(">") || /^>\s*\[!/.test(trimmed))) return i;
        if (!isCallout && /^#{1,6}\s+/.test(trimmed) && !/^### \d{4}-\d{2}-\d{2}$/.test(trimmed)) return i;
    }
    return lines.length;
}

function unquoteManagedLine(line: string, isCallout: boolean): string {
    if (!isCallout) return line;
    return line.replace(/^>\s?/, "");
}

function getDidaSyncCandidateHeaders(targetHeader?: string): string[] {
    const headers = [targetHeader || "", "> [!todo]", "> [!didasync]"]
        .map((header) => (header || "").trim())
        .filter(Boolean);
    return Array.from(new Set(headers));
}

function normalizeProjectKey(project: string): string {
    const trimmed = project.trim();
    return /^(id|name):/.test(trimmed) ? trimmed : `name:${trimmed}`;
}

function isValidDateOnly(value: string): boolean {
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function invalidConfig(error: string): {
    config: DidaSyncBlockConfig;
    range: DidaSyncBlockRange;
    projectKeys: string[];
    error: string;
} {
    return {
        config: { range: "", projects: [] },
        range: { type: "custom", startDate: "1970-01-01", endDate: "1970-01-01" },
        projectKeys: [],
        error
    };
}
