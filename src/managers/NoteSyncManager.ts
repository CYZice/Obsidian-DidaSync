import { App, normalizePath, Notice, TFile } from "obsidian";
import DidaSyncPlugin from "../main";
import { DidaNoteLayout, DidaNoteSyncRecord, DidaNoteSyncRunSource, DidaNoteSyncStatus, DidaNoteSyncSummary, DidaTask, INBOX_PROJECT_NAME } from "../types";
import { resolveWholeEntityConflict } from "../sync/WholeEntityConflictPolicy";
import { LocalDeletionTracker } from "../sync/LocalDeletionTracker";
import { NoteFileIndex, notePathStem, readNoteFileIndex } from "../sync/NoteFileIndex";
import { buildConflictStem, sanitizeNoteFilenameStem } from "../noteFilename";
import { parseNoteDocument, renderNoteDocument } from "../noteDocument";

interface NoteSyncOptions {
    silent?: boolean;
    suppressNoopNotice?: boolean;
    source?: DidaNoteSyncRunSource;
}

/**
 * Persisted, non-localized text. Existing vaults already store this exact string
 * as `record.error`, and duplicate detection relies on it, so it must keep its
 * original wording even though it never appears in the English UI.
 */
const DUPLICATE_LOCAL_FILE_ERROR = "检测到多个本地 Markdown 拥有相同 didaNoteId，请先手动清理重复文件。";

export class NoteSyncManager {
    app: App;
    plugin: DidaSyncPlugin;
    private localDeletionTracker: LocalDeletionTracker;
    private renamingFiles = new Set<TFile>();

    constructor(app: App, plugin: DidaSyncPlugin) {
        this.app = app;
        this.plugin = plugin;
        this.localDeletionTracker = new LocalDeletionTracker(app, plugin);
    }

    async syncNow(options: NoteSyncOptions = {}): Promise<DidaNoteSyncSummary> {
        const source = options.source || "manual";
        const startedAt = new Date().toISOString();
        const summary = this.createEmptySummary();

        try {
            if (!this.plugin.settings.enableDidaNoteSync) {
                summary.outcome = "skipped";
                summary.summaryText = this.plugin.t("noteSync.disabled");
                return await this.persistSummary(summary, source, startedAt, this.shouldSilenceSummaryNotice(summary, options));
            }
            if (!this.plugin.settings.accessToken) throw new Error(this.plugin.t("error.oauthRequired"));
            if ((this.plugin.settings.didaNoteSyncProjectIds || []).filter(Boolean).length === 0) {
                summary.outcome = "skipped";
                summary.summaryText = this.plugin.t("noteSync.noProjectsSelected");
                return await this.persistSummary(summary, source, startedAt, this.shouldSilenceSummaryNotice(summary, options));
            }

            this.clearCachedNoteTasks();
            const files: NoteFileIndex = new Map();
            await this.localDeletionTracker.scan(files);

            const remoteNotes = await this.fetchRemoteNotes();
            summary.fetched = remoteNotes.length;
            summary.missing = this.markMissingRemoteRecords(remoteNotes);

            for (const note of remoteNotes) {
                try {
                    const result = await this.syncRemoteNote(note, files);
                    summary[result]++;
                } catch (error: any) {
                    const message = this.normalizeErrorMessage(error, this.plugin.t("noteSync.failed"));
                    summary.errors.push(message);
                    this.markNoteError(note, message, files);
                }
            }

            summary.outcome = this.resolveSummaryOutcome(summary);
            summary.summaryText = this.formatSyncNotice(summary);
            return await this.persistSummary(summary, source, startedAt, this.shouldSilenceSummaryNotice(summary, options));
        } catch (error: any) {
            const message = this.normalizeErrorMessage(error, this.plugin.t("noteSync.failed"));
            summary.outcome = "failed";
            summary.summaryText = message;
            summary.errors.push(message);
            await this.persistSummary(summary, source, startedAt, true);
            throw error;
        }
    }

    async fetchRemoteNotes(): Promise<DidaTask[]> {
        const projectIds = (this.plugin.settings.didaNoteSyncProjectIds || []).filter(Boolean);
        if (projectIds.length === 0) {
            return [];
        }
        const seen = new Set<string>();
        const notes: DidaTask[] = [];
        for (const projectId of projectIds) {
            const remote = await this.plugin.apiClient.filterTasks({
                kind: ["NOTE"],
                status: [0],
                projectIds: [projectId]
            });
            if (!Array.isArray(remote)) continue;
            const sourceProject = this.getProjectDisplayForSync(projectId);
            remote.forEach((task) => {
                const normalized = this.plugin.normalizeRemoteTask({
                    ...task,
                    projectId: task.projectId || sourceProject.id,
                    projectName: task.projectName || sourceProject.name,
                    projectKind: task.projectKind || sourceProject.kind,
                    projectViewMode: task.projectViewMode || sourceProject.viewMode
                }, sourceProject);
                if (normalized.kind !== "NOTE") return;
                normalized.updatedAt = task.modifiedTime || task.updatedAt;
                const didaId = normalized.didaId || normalized.id;
                if (didaId && seen.has(didaId)) return;
                if (didaId) seen.add(didaId);
                notes.push(normalized);
            });
        }
        return notes;
    }

    async deleteLocalRecord(didaId: string): Promise<boolean> {
        const records = Array.isArray(this.plugin.settings.didaNoteSyncRecords)
            ? this.plugin.settings.didaNoteSyncRecords
            : [];
        const next = records.filter((record) => record.didaId !== didaId);
        if (next.length === records.length) return false;
        this.plugin.settings.didaNoteSyncRecords = next;
        this.clearCachedNoteTasks(didaId);
        await this.plugin.saveSettings();
        this.plugin.refreshTaskView();
        return true;
    }

    async shouldSyncRename(file: TFile): Promise<boolean> {
        if (!this.plugin.settings.didaNoteSyncTitleToFilename || this.renamingFiles.has(file)) return false;
        const content = await this.app.vault.cachedRead(file);
        if (!content.includes("didaNoteId")) return false;
        const { frontmatter } = parseNoteDocument(content);
        if (typeof frontmatter.didaNoteId !== "string") return false;
        const record = this.findRecord(frontmatter.didaNoteId);
        if ((this.plugin.settings.detachedSyncEntities || []).includes("note:" + frontmatter.didaNoteId)) return false;
        return !!record && this.fileStemChanged(record, file);
    }

    async forcePullRecord(didaId: string): Promise<boolean> {
        const file = this.requireUniqueFile(didaId, await readNoteFileIndex(this.app));
        const record = await this.ensureRecord(didaId, file);
        if (!record) throw new Error(this.plugin.t("noteSync.recordMissing"));

        const remoteNotes = await this.fetchRemoteNotes();
        const remote = remoteNotes.find((note) => (note.didaId || note.id) === didaId);
        if (!remote) {
            record.remoteMissing = true;
            record.status = "missing";
            record.error = this.plugin.t("noteSync.remoteMissing");
            await this.persistManualActionSummary({
                synced: 0,
                pushed: 0,
                summaryText: this.plugin.t("noteSync.remoteMissing")
            });
            return false;
        }

        const layout = this.desiredLayout();
        const body = this.getNoteBody(remote);
        if (file) {
            await this.applyNote(file, remote, body, layout, layout === "plain" || record.contentFormat === "plain");
        } else {
            await this.createSyncedNote(remote, layout);
        }
        await this.persistManualActionSummary({
            synced: 1,
            pushed: 0,
            summaryText: this.plugin.t("noteSync.updated")
        });
        return true;
    }

    async forcePushRecord(didaId: string): Promise<boolean> {
        const file = this.requireUniqueFile(didaId, await readNoteFileIndex(this.app));
        const record = await this.ensureRecord(didaId, file);
        if (!record) throw new Error(this.plugin.t("noteSync.recordMissing"));

        if (!file) throw new Error(this.plugin.t("noteSync.localMissing"));

        const parsed = await this.readParsedFile(file, didaId);
        const note: DidaTask = {
            id: didaId,
            didaId,
            title: record.title,
            content: parsed.body,
            projectId: record.projectId || "",
            projectName: record.projectName,
            status: 0,
            kind: "NOTE",
            items: [],
            etag: record.etag || undefined,
            updatedAt: record.remoteModifiedTime || undefined
        };
        const layout = this.desiredLayout();
        if (layout === "plain" || record.contentFormat === "plain") {
            const title = layout === "plain" && this.fileStemChanged(record, file) ? file.basename : record.title;
            const body = this.readLocalBody(parsed.body, record);
            await this.pushLocalToRemote(note, body, title);
            await this.applyNote(file, note, body, layout, layout !== (record.contentFormat || "heading") && title !== file.basename);
        } else {
            await this.pushLocalToRemote(note, parsed.body);
            const hash = this.hashMarkdownBody(parsed.body);
            await this.writeSyncedFile(file, note, parsed.body, hash, "synced");
            this.upsertRecord(note, file.path, hash, "synced");
        }
        await this.persistManualActionSummary({
            synced: 0,
            pushed: 1,
            summaryText: this.plugin.t("noteSync.updated")
        });
        return true;
    }

    private createEmptySummary(): DidaNoteSyncSummary {
        return {
            outcome: "skipped",
            fetched: 0,
            synced: 0,
            pushed: 0,
            conflicts: 0,
            skipped: 0,
            missing: 0,
            errors: [],
            summaryText: ""
        };
    }

    private async persistSummary(
        summary: DidaNoteSyncSummary,
        source: DidaNoteSyncRunSource,
        startedAt: string,
        silent: boolean
    ): Promise<DidaNoteSyncSummary> {
        this.plugin.settings.didaNoteSyncLastRun = {
            ...summary,
            source,
            startedAt,
            finishedAt: new Date().toISOString()
        };
        await this.plugin.saveSettings();
        this.plugin.refreshTaskView();
        if (!silent && summary.summaryText) {
            new Notice(summary.summaryText);
        }
        return summary;
    }

    private shouldSilenceSummaryNotice(summary: DidaNoteSyncSummary, options: NoteSyncOptions) {
        if (options.silent === true) return true;
        if (options.suppressNoopNotice !== true) return false;
        const hasChanges = summary.synced > 0 || summary.pushed > 0 || summary.conflicts > 0 || summary.missing > 0 || summary.errors.length > 0;
        return !hasChanges;
    }

    private async persistManualActionSummary(partial: {
        synced: number;
        pushed: number;
        summaryText: string;
    }) {
        const errors = this.collectRecordErrors();
        const summary: DidaNoteSyncSummary = {
            outcome: this.resolveRecordSummaryOutcome(partial.synced, partial.pushed, errors.length),
            fetched: this.plugin.settings.didaNoteSyncLastRun?.fetched || 0,
            synced: partial.synced,
            pushed: partial.pushed,
            conflicts: this.countRecordsByStatus("conflict"),
            skipped: 0,
            missing: this.countMissingRecords(),
            errors,
            summaryText: partial.summaryText
        };
        await this.persistSummary(summary, "manual", new Date().toISOString(), true);
    }

    private resolveRecordSummaryOutcome(synced: number, pushed: number, errorCount: number): DidaNoteSyncSummary["outcome"] {
        const issueCount = this.countRecordsByStatus("conflict") + this.countMissingRecords() + errorCount;
        if (issueCount > 0) {
            return synced > 0 || pushed > 0 ? "partial" : "failed";
        }
        return synced === 0 && pushed === 0 ? "skipped" : "success";
    }

    private resolveSummaryOutcome(summary: DidaNoteSyncSummary): DidaNoteSyncSummary["outcome"] {
        const hasChanges = summary.synced > 0 || summary.pushed > 0;
        if (summary.errors.length > 0) {
            return hasChanges || summary.conflicts > 0 || summary.missing > 0 ? "partial" : "failed";
        }
        if (summary.conflicts > 0 || summary.missing > 0) return "partial";
        if (summary.fetched === 0) return "skipped";
        return "success";
    }

    private formatSyncNotice(summary: DidaNoteSyncSummary): string {
        if (summary.errors.length > 0) return this.plugin.t("noteSync.summaryFailed", { count: summary.errors.length });
        if (summary.conflicts > 0) return this.plugin.t("noteSync.summaryConflicts", { count: summary.conflicts });
        const changedParts: string[] = [];
        if (summary.synced > 0) changedParts.push(this.plugin.t("noteSync.summaryPulled", { count: summary.synced }));
        if (summary.pushed > 0) changedParts.push(this.plugin.t("noteSync.summaryPushed", { count: summary.pushed }));
        if (summary.missing > 0) changedParts.push(this.plugin.t("noteSync.summaryMissing", { count: summary.missing }));
        if (changedParts.length > 0) return this.plugin.t("noteSync.summaryDone", { parts: changedParts.join(this.plugin.t("modal.visibility.join")) });
        if (summary.fetched === 0) return this.plugin.t("noteSync.nothingToSync");
        return this.plugin.t("noteSync.upToDate");
    }

    private normalizeErrorMessage(error: unknown, fallback: string): string {
        if (error instanceof Error && error.message) return error.message;
        if (typeof error === "string" && error.trim()) return error.trim();
        const message = (error as any)?.message;
        return typeof message === "string" && message.trim() ? message.trim() : fallback;
    }

    private async syncRemoteNote(note: DidaTask, files: NoteFileIndex): Promise<"synced" | "pushed" | "conflicts" | "skipped"> {
        const didaId = note.didaId || note.id;
        if (!didaId) return "skipped";

        const layout = this.desiredLayout();
        if ((this.plugin.settings.detachedSyncEntities || []).includes("note:" + didaId)) return "skipped";
        const file = this.requireUniqueFile(didaId, files);
        const record = await this.ensureRecord(didaId, file, note);
        if (!file) {
            if (record) {
                if (this.localDeletionTracker.list().some(candidate => candidate.id === "note:" + didaId)) return "skipped";
                throw new Error(this.plugin.t("noteSync.localMissing"));
            }
            await this.createSyncedNote(note, layout);
            return "synced";
        }

        const current = await this.readParsedFile(file, didaId);
        if (layout === "plain" || record.contentFormat === "plain") {
            return this.syncNoteWithFilename(note, record, file, current.body, layout);
        }

        const body = this.buildLocalMarkdownBody(note, this.getNoteBody(note));
        const remoteHash = this.hashMarkdownBody(body);
        const localHash = this.hashMarkdownBody(current.body);
        const remoteChanged = this.remoteChanged(record, note, remoteHash);
        const localChanged = localHash !== record.lastSyncedContentHash;

        if (localChanged && remoteChanged) {
            const decision = resolveWholeEntityConflict({
                localModifiedAt: file.stat?.mtime,
                remoteModifiedAt: (note as any).updatedAt || (note as any).modifiedTime
            });
            if (decision === "unresolvable") {
                throw new Error(this.plugin.t("noteSync.conflictTimestampsUncomparable"));
            }
            if (decision === "local") {
                await this.pushLocalToRemote(note, current.body);
                const pushedHash = this.hashMarkdownBody(current.body);
                await this.writeSyncedFile(file, note, current.body, pushedHash, "synced");
                this.upsertRecord(note, file.path, pushedHash, "synced");
                return "pushed";
            }
            await this.writeSyncedFile(file, note, body, remoteHash, "synced");
            this.upsertRecord(note, file.path, remoteHash, "synced");
            return "synced";
        }

        if (localChanged) {
            await this.pushLocalToRemote(note, current.body);
            const pushedHash = this.hashMarkdownBody(current.body);
            await this.writeSyncedFile(file, note, current.body, pushedHash, "synced");
            this.upsertRecord(note, file.path, pushedHash, "synced");
            return "pushed";
        }

        if (remoteChanged) {
            await this.writeSyncedFile(file, note, body, remoteHash, "synced");
            this.upsertRecord(note, file.path, remoteHash, "synced");
            return "synced";
        }

        this.upsertRecord(
            note,
            file.path,
            record.lastSyncedContentHash,
            "synced"
        );
        return "skipped";
    }

    private desiredLayout(): DidaNoteLayout {
        return this.plugin.settings.didaNoteSyncTitleToFilename ? "plain" : "heading";
    }

    private fileStemChanged(record: DidaNoteSyncRecord, file: TFile) {
        const previousStem = record.localFileStem || notePathStem(record.path);
        return !!previousStem && previousStem !== file.basename;
    }

    private readLocalBody(markdown: string, record: DidaNoteSyncRecord) {
        if (record.contentFormat === "plain") return markdown;
        const lines = markdown.split("\n");
        const heading = (record.title || "Untitled").trim() || "Untitled";
        if (lines[0]?.trimEnd() === "## " + heading) return lines.slice(1).join("\n");
        return markdown;
    }

    private async syncNoteWithFilename(
        note: DidaTask, record: DidaNoteSyncRecord, file: TFile, markdown: string, layout: DidaNoteLayout
    ): Promise<"synced" | "pushed" | "skipped"> {
        const previousLayout = record.contentFormat || "heading";
        const migration = layout !== previousLayout;
        const remoteTitle = note.title ?? "";
        const baseTitle = record.title;
        const localRenamed = layout === "plain" && this.fileStemChanged(record, file);
        const remoteRenamed = remoteTitle !== baseTitle;
        if (localRenamed && remoteRenamed && file.basename !== remoteTitle) {
            throw new Error(this.plugin.t("noteSync.titleConflict"));
        }
        const title = localRenamed ? file.basename : remoteTitle;

        const local = this.readLocalBody(markdown, record);
        const remote = this.getNoteBody(note);
        // Legacy hashes include the generated heading. Use the previous title
        // so a cloud rename does not look like a cloud body edit.
        const remoteAtBaseTitle = previousLayout === "plain"
            ? this.normalizeNoteBody(remote)
            : this.buildLocalMarkdownBody({ ...note, title: baseTitle }, remote);
        const localChanged = this.hashMarkdownBody(markdown) !== record.lastSyncedContentHash;
        const remoteChanged = this.hashMarkdownBody(remoteAtBaseTitle) !== record.lastSyncedContentHash;
        const contentDiffers = this.hashMarkdownBody(this.normalizeNoteBody(local)) !==
            this.hashMarkdownBody(this.normalizeNoteBody(remote));
        let body = localChanged && !remoteChanged ? local : remote;
        if (localChanged && remoteChanged && contentDiffers) {
            const winner = resolveWholeEntityConflict({
                localModifiedAt: file.stat.mtime,
                remoteModifiedAt: note.updatedAt || note.modifiedTime
            });
            if (winner === "unresolvable") throw new Error(this.plugin.t("noteSync.conflictTimestampsUncomparable"));
            if (winner === "local") body = local;
        }

        const projected = this.projectNoteBody({ ...note, title }, body, layout);
        const push = title !== remoteTitle || (body === local && contentDiffers);
        const rename = migration || (layout === "plain" && remoteRenamed && !localRenamed);
        const refresh = this.remoteChanged(record, note, record.lastSyncedContentHash);
        if (push) await this.pushLocalToRemote(note, body, title);
        if (push || rename || refresh || this.hashMarkdownBody(projected) !== this.hashMarkdownBody(markdown)) {
            await this.applyNote(file, note, body, layout, rename && !localRenamed, markdown);
            return push ? "pushed" : "synced";
        }
        this.upsertRecord(note, file.path, record.lastSyncedContentHash, "synced", undefined, layout);
        return "skipped";
    }

    private normalizeNoteBody(body: string) {
        return body.replace(/\r\n/g, "\n").replace(/^\n+/, "").trimEnd();
    }

    private projectNoteBody(note: DidaTask, body: string, layout: DidaNoteLayout) {
        return layout === "plain" ? this.normalizeNoteBody(body) : this.buildLocalMarkdownBody(note, body);
    }

    private async applyNote(file: TFile, note: DidaTask, body: string, layout: DidaNoteLayout, rename: boolean, expectedBody?: string) {
        if (rename) await this.renameNoteFile(file, note, layout);
        const projected = this.projectNoteBody(note, body, layout);
        const hash = this.hashMarkdownBody(projected);
        await this.writeSyncedFile(file, note, projected, hash, "synced", layout, expectedBody);
        this.upsertRecord(note, file.path, hash, "synced", undefined, layout);
    }

    private async createSyncedNote(note: DidaTask, layout: DidaNoteLayout) {
        const path = this.buildUniqueNotePath(note, layout);
        const body = this.projectNoteBody(note, this.getNoteBody(note), layout);
        const hash = this.hashMarkdownBody(body);
        const file = await this.createNoteFile(path, note, body, hash, layout);
        this.upsertRecord(note, file.path, hash, "synced", undefined, layout);
    }

    private markNoteError(note: DidaTask, message: string, files: NoteFileIndex) {
        const didaId = note.didaId || note.id;
        if (!didaId) return;

        const record = this.findRecord(didaId);
        if (record) {
            record.status = "error";
            record.error = message;
        } else if (message === DUPLICATE_LOCAL_FILE_ERROR) {
            this.upsertRecord(note, files.get(didaId)[0].path, "", "error", message);
        }
    }

    private getNoteBody(note: DidaTask): string {
        return String(note.content || note.desc || "").replace(/\r\n/g, "\n");
    }

    private buildLocalMarkdownBody(note: DidaTask, body: string): string {
        const title = (note.title || "Untitled").trim() || "Untitled";
        const normalizedBody = String(body || "").replace(/\r\n/g, "\n").replace(/^\n+/, "").trimEnd();
        return normalizedBody ? `## ${title}\n\n${normalizedBody}` : `## ${title}`;
    }

    private hashMarkdownBody(body: string) {
        return this.hash(String(body || "").replace(/\r\n/g, "\n").trimEnd());
    }

    private extractLocalNoteContent(markdownBody: string, fallbackTitle: string = "Untitled"): { title: string; content: string } {
        const normalized = String(markdownBody || "").replace(/\r\n/g, "\n");
        const lines = normalized.split("\n");
        const headingIndex = lines.findIndex((line) => /^##(?!#)\s+/.test(line.trim()));
        if (headingIndex === -1) {
            return {
                title: (fallbackTitle || "Untitled").trim() || "Untitled",
                content: normalized.replace(/^\n+/, "").trimEnd()
            };
        }

        const title = lines[headingIndex].trim().replace(/^##(?!#)\s+/, "").trim() || fallbackTitle || "Untitled";
        const contentLines = [
            ...lines.slice(0, headingIndex),
            ...lines.slice(headingIndex + 1)
        ];
        return {
            title: title.trim() || "Untitled",
            content: contentLines.join("\n").replace(/^\n+/, "").trimEnd()
        };
    }

    private remoteChanged(record: DidaNoteSyncRecord, note: DidaTask, remoteHash: string): boolean {
        const remoteModified = (note as any).updatedAt || (note as any).modifiedTime || null;
        if (record.status === "conflict") {
            return (!!note.etag && note.etag !== record.etag) ||
                (!!remoteModified && remoteModified !== record.remoteModifiedTime);
        }
        return remoteHash !== record.lastSyncedContentHash ||
            (!!note.etag && note.etag !== record.etag) ||
            (!!remoteModified && remoteModified !== record.remoteModifiedTime);
    }

    private async pushLocalToRemote(note: DidaTask, body: string, title?: string) {
        const didaId = note.didaId || note.id;
        if (!didaId) throw new Error(this.plugin.t("noteSync.missingDidaId"));
        const localNote = title === undefined
            ? this.extractLocalNoteContent(body, note.title)
            : { title, content: this.normalizeNoteBody(body) };
        const payload = {
            id: didaId,
            title: localNote.title,
            content: localNote.content,
            desc: localNote.content,
            projectId: note.projectId,
            status: note.status ?? 0,
            kind: "NOTE",
            startDate: note.startDate || undefined,
            dueDate: note.dueDate || undefined,
            isAllDay: note.isAllDay ?? true,
            timeZone: note.timeZone || this.plugin.getUserTimeZone()
        };
        const updated = await this.plugin.apiClient.updateNote(didaId, payload);
        note.title = localNote.title;
        if (updated && typeof updated === "object") {
            note.etag = updated.etag || note.etag;
            note.updatedAt = updated.modifiedTime || updated.updatedAt || new Date().toISOString();
        } else {
            note.updatedAt = new Date().toISOString();
        }
    }

    private requireUniqueFile(didaId: string, files: NoteFileIndex): TFile | undefined {
        const matches = files.get(didaId) || [];
        if (matches.length > 1) throw new Error(DUPLICATE_LOCAL_FILE_ERROR);
        return matches[0];
    }

    private async ensureRecord(didaId: string, file?: TFile, note?: DidaTask): Promise<DidaNoteSyncRecord | undefined> {
        const existing = this.findRecord(didaId);
        if (existing?.lastSyncedContentHash || !file) return existing;
        const parsed = await this.readParsedFile(file, didaId);
        const adopted = this.buildRecordFromFile(file, parsed, note);
        this.mergeRecord(adopted);
        return adopted;
    }

    private buildRecordFromFile(file: TFile, parsed: ReturnType<typeof parseNoteDocument>, note?: DidaTask): DidaNoteSyncRecord {
        const frontmatter = parsed.frontmatter || {};
        const didaId = String(frontmatter.didaNoteId || note?.didaId || note?.id || "");
        const projectInfo = note && this.plugin.resolveTaskProjectInfo
            ? this.plugin.resolveTaskProjectInfo(note)
            : { id: note?.projectId, name: note?.projectName || note?.projectId };
        return {
            didaId,
            title: typeof frontmatter.didaNoteTitle === "string" ? frontmatter.didaNoteTitle : note?.title ?? file.basename,
            contentFormat: frontmatter.didaNoteLayout === "plain" ? "plain" : "heading",
            localFileStem: this.normalizeOptionalString(frontmatter.didaNoteFileStem) || file.basename,
            path: file.path,
            projectId: projectInfo?.id || note?.projectId,
            projectName: projectInfo?.name || note?.projectName || note?.projectId,
            etag: this.normalizeOptionalString(frontmatter.didaEtag ?? frontmatter.didaRemoteEtag),
            remoteModifiedTime: this.normalizeOptionalString(frontmatter.didaModifiedTime ?? frontmatter.didaRemoteModifiedTime),
            lastSyncedContentHash: this.normalizeOptionalString(frontmatter.didaLastSyncedContentHash) || this.hashMarkdownBody(parsed.body),
            lastSyncedAt: this.normalizeOptionalString(frontmatter.didaLastSyncedAt) || new Date().toISOString(),
            status: this.normalizeRecordStatus(frontmatter.didaNoteSyncStatus),
            remoteMissing: false,
            error: undefined
        };
    }

    private mergeRecord(record: DidaNoteSyncRecord) {
        const records = Array.isArray(this.plugin.settings.didaNoteSyncRecords)
            ? this.plugin.settings.didaNoteSyncRecords
            : [];
        const index = records.findIndex((item) => item.didaId === record.didaId);
        if (index === -1) records.push(record);
        else records[index] = record;
        this.plugin.settings.didaNoteSyncRecords = records;
    }

    private normalizeRecordStatus(value: unknown): DidaNoteSyncStatus {
        return typeof value === "string" && ["synced", "conflict", "error", "missing"].includes(value)
            ? value as DidaNoteSyncStatus
            : "synced";
    }

    private normalizeOptionalString(value: unknown): string | null {
        if (typeof value !== "string") return null;
        const trimmed = value.trim();
        return trimmed ? trimmed : null;
    }

    private async readParsedFile(file: TFile, didaId: string) {
        const parsed = parseNoteDocument(await this.app.vault.cachedRead(file));
        if (parsed.frontmatter.didaNoteId !== didaId) throw new Error(this.plugin.t("noteSync.localMissing"));
        return parsed;
    }

    private async createNoteFile(path: string, note: DidaTask, body: string, hash: string, layout: DidaNoteLayout): Promise<TFile> {
        const normalized = normalizePath(path.endsWith(".md") ? path : `${path}.md`);
        const parts = normalized.split("/").filter(Boolean);
        let current = "";
        for (const part of parts.slice(0, -1)) {
            current = current ? `${current}/${part}` : part;
            const existingFolder = this.app.vault.getAbstractFileByPath(current);
            if (existingFolder instanceof TFile) {
                throw new Error(this.plugin.t("noteSync.folderPathOccupiedByFile", { path: current }));
            }
            if (!existingFolder) {
                await this.app.vault.createFolder(current);
            }
        }
        const existing = this.app.vault.getAbstractFileByPath(normalized);
        if (existing) throw new Error(this.plugin.t("noteSync.notePathOccupied", { path: normalized }));
        return await this.app.vault.create(normalized, this.renderFile(note, body, hash, "synced", layout, notePathStem(normalized)));
    }

    private buildUniqueNotePath(note: DidaTask, layout: DidaNoteLayout, file?: TFile) {
        const didaId = note.didaId || note.id;
        const root = file
            ? file.path.split("/").slice(0, -1).join("/")
            : (this.plugin.settings.didaNoteSyncFolder ?? "DidaNotes").trim();
        const base = layout === "plain"
            ? sanitizeNoteFilenameStem(note.title)
            : this.slugify(note.title || "Untitled") + "-" + didaId.slice(-6);
        const occupied = new Set(this.app.vault.getAllLoadedFiles()
            .filter(other => other !== file)
            .map(other => other.path.toLowerCase()));
        for (const record of this.plugin.settings.didaNoteSyncRecords || []) {
            if (record.didaId !== didaId) occupied.add(record.path.toLowerCase());
        }
        for (let index = 0; ; index++) {
            const stem = layout === "plain" ? buildConflictStem(base, index) : index === 0 ? base : base + "-" + (index + 1);
            const path = normalizePath(root ? root + "/" + stem + ".md" : stem + ".md");
            if (!occupied.has(path.toLowerCase())) return path;
        }
    }

    private async renameNoteFile(file: TFile, note: DidaTask, layout: DidaNoteLayout) {
        const path = this.buildUniqueNotePath(note, layout, file);
        if (path === file.path) return;
        this.renamingFiles.add(file);
        try {
            await this.app.fileManager.renameFile(file, path);
            const record = this.findRecord(note.didaId || note.id);
            if (record) {
                record.path = file.path;
                record.localFileStem = file.basename;
            }
        } finally {
            this.renamingFiles.delete(file);
        }
    }

    private async writeSyncedFile(file: TFile, note: DidaTask, body: string, hash: string, status: "synced" | "conflict", layout: DidaNoteLayout = "heading", expectedBody?: string) {
        await this.app.vault.process(file, content => {
            const { frontmatter, body: currentBody } = parseNoteDocument(content);
            if (frontmatter.didaNoteId !== (note.didaId || note.id)) {
                throw new Error(this.plugin.t("noteSync.localMissing"));
            }
            if (expectedBody !== undefined && expectedBody !== currentBody) {
                throw new Error(this.plugin.t("noteSync.editedDuringSync"));
            }
            return this.renderFile(note, body, hash, status, layout, file.basename, frontmatter);
        });
    }

    private renderFile(note: DidaTask, body: string, hash: string, status: "synced" | "conflict", layout: DidaNoteLayout, fileStem: string, existing?: Record<string, unknown>) {
        const didaId = note.didaId || note.id;
        const frontmatter = {
            didaNoteId: didaId,
            didaNoteKind: "NOTE",
            didaNoteSyncStatus: status,
            didaNoteLayout: layout,
            didaNoteTitle: note.title ?? "",
            didaNoteFileStem: fileStem,
            didaEtag: note.etag || "",
            didaModifiedTime: (note as any).updatedAt || "",
            didaLastSyncedContentHash: hash,
            didaLastSyncedAt: new Date().toISOString()
        };
        return renderNoteDocument(frontmatter, body, existing);
    }

    private findRecord(didaId: string): DidaNoteSyncRecord | undefined {
        return (this.plugin.settings.didaNoteSyncRecords || []).find((record) => record.didaId === didaId);
    }

    private markMissingRemoteRecords(remoteNotes: DidaTask[]): number {
        const records = Array.isArray(this.plugin.settings.didaNoteSyncRecords)
            ? this.plugin.settings.didaNoteSyncRecords
            : [];
        if (records.length === 0) return 0;

        const selectedProjectIds = new Set((this.plugin.settings.didaNoteSyncProjectIds || []).filter(Boolean));
        if (selectedProjectIds.size === 0) return 0;

        const remoteIds = new Set(remoteNotes.map((note) => note.didaId || note.id).filter(Boolean));
        let missing = 0;
        records.forEach((record) => {
            if (record.projectId && !selectedProjectIds.has(record.projectId)) return;
            if (remoteIds.has(record.didaId)) return;
            if (!record.remoteMissing || record.status !== "missing") missing++;
            record.remoteMissing = true;
            record.status = "missing";
            record.error = this.plugin.t("noteSync.remoteMissing");
        });
        return missing;
    }

    private upsertRecord(note: DidaTask, path: string, hash: string, status: "synced" | "conflict" | "error", error?: string, layout: DidaNoteLayout = "heading") {
        const didaId = note.didaId || note.id;
        if (!didaId) return;
        const noteWithProject = this.withSelectedNoteProjectFallback(note);

        const records = Array.isArray(this.plugin.settings.didaNoteSyncRecords)
            ? this.plugin.settings.didaNoteSyncRecords
            : [];
        const projectInfo = this.plugin.resolveTaskProjectInfo
            ? this.plugin.resolveTaskProjectInfo(noteWithProject)
            : { id: noteWithProject.projectId, name: noteWithProject.projectName || noteWithProject.projectId };
        const next: DidaNoteSyncRecord = {
            didaId,
            title: noteWithProject.title ?? "",
            contentFormat: layout,
            localFileStem: notePathStem(path),
            path,
            projectId: projectInfo.id || noteWithProject.projectId,
            projectName: projectInfo.name || noteWithProject.projectName || noteWithProject.projectId,
            etag: noteWithProject.etag || null,
            remoteModifiedTime: (noteWithProject as any).updatedAt || null,
            lastSyncedContentHash: hash,
            lastSyncedAt: new Date().toISOString(),
            status,
            remoteMissing: false,
            error
        };
        const index = records.findIndex((record) => record.didaId === didaId);
        if (index === -1) records.push(next);
        else records[index] = next;
        this.plugin.settings.didaNoteSyncRecords = records;
    }

    private getSingleSelectedNoteProjectFallback() {
        const ids = (this.plugin.settings.didaNoteSyncProjectIds || []).filter(Boolean);
        if (ids.length !== 1) return null;
        return this.getProjectDisplayForSync(ids[0]);
    }

    private getProjectDisplayForSync(projectId: string) {
        if (typeof this.plugin.getProjectDisplayInfo === "function") {
            const display = this.plugin.getProjectDisplayInfo(projectId);
            return {
                id: display.id || projectId,
                name: display.name || projectId,
                kind: display.kind || "NOTE",
                viewMode: display.viewMode || "note"
            };
        }
        const id = typeof this.plugin.normalizeProjectDisplayId === "function"
            ? this.plugin.normalizeProjectDisplayId(projectId)
            : projectId;
        const catalog = typeof this.plugin.getProjectCatalog === "function"
            ? this.plugin.getProjectCatalog()
            : [];
        const project = Array.isArray(catalog) ? catalog.find((entry: any) => entry?.id === id) : null;
        return {
            id,
            name: id === "inbox" ? INBOX_PROJECT_NAME : project?.name || id,
            kind: project?.kind || "NOTE",
            viewMode: project?.viewMode || "note"
        };
    }

    private withSelectedNoteProjectFallback(note: DidaTask): DidaTask {
        if (note.projectId) return note;
        const fallback = this.getSingleSelectedNoteProjectFallback();
        if (!fallback) return note;
        return {
            ...note,
            projectId: fallback.id,
            projectName: note.projectName || fallback.name,
            projectKind: note.projectKind || fallback.kind,
            projectViewMode: note.projectViewMode || fallback.viewMode
        };
    }

    private clearCachedNoteTasks(didaId?: string) {
        if (!Array.isArray(this.plugin.settings.tasks)) return 0;
        const before = this.plugin.settings.tasks.length;
        this.plugin.settings.tasks = this.plugin.settings.tasks.filter((task: DidaTask) => {
            if (!this.isCachedNoteTask(task)) return true;
            if (!didaId) return false;
            return task.didaId !== didaId && task.id !== didaId;
        });
        return before - this.plugin.settings.tasks.length;
    }

    private isCachedNoteTask(task: DidaTask | null | undefined) {
        if (!task || typeof task !== "object") return false;
        if (typeof this.plugin.isNoteListItem === "function") return this.plugin.isNoteListItem(task);
        return task.kind === "NOTE" ||
            task.projectKind === "NOTE" ||
            (typeof task.projectViewMode === "string" && task.projectViewMode.trim().toLowerCase() === "note");
    }

    private countRecordsByStatus(status: DidaNoteSyncStatus): number {
        return (this.plugin.settings.didaNoteSyncRecords || []).filter((record) => record.status === status).length;
    }

    private countMissingRecords(): number {
        return (this.plugin.settings.didaNoteSyncRecords || []).filter((record) => record.status === "missing" || record.remoteMissing).length;
    }

    private collectRecordErrors(): string[] {
        return (this.plugin.settings.didaNoteSyncRecords || [])
            .filter((record) => record.status === "error" && typeof record.error === "string" && record.error.trim())
            .map((record) => record.error!.trim());
    }

    private slugify(value: string): string {
        const sanitized = value
            .replace(/[\\/:*?"<>|#^\[\]]/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 80);
        return sanitized || "Untitled";
    }

    private hash(value: string): string {
        let hash = 2166136261;
        for (let i = 0; i < value.length; i++) {
            hash ^= value.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(16).padStart(8, "0");
    }
}
