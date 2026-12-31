import { App, Modal, Notice, Setting, TFile, setIcon } from "obsidian";
import DidaSyncPlugin from "../main";
import {
    TaskNoteDidaBlockAnalysis,
    TaskNoteSyncRangeType
} from "../managers/TaskNoteSyncManager";
import { DidaSyncBlockConfig, parseDidaSyncRange } from "../taskNoteBlock";
import { ProjectCatalogEntry } from "../types";
import { DatePickerModal } from "./DatePickerModal";
import { TaskNoteProjectPickerModal } from "./TaskNoteProjectPickerModal";

type TaskNoteAction = { mode: "note" } | { mode: "blocks"; editLine?: number };

export class TaskNoteSyncModal extends Modal {
    plugin: DidaSyncPlugin;
    sourceFile: TFile | null;
    targetFile: TFile | null = null;
    private readonly mode: TaskNoteAction["mode"];
    private readonly editLine?: number;
    rangeType: TaskNoteSyncRangeType = "day";
    createNewFile = false;
    baseDate = "";
    startDate = "";
    endDate = "";
    projectScope: "all" | "visible" | "custom" = "all";
    selectedProjectKeys: string[] = [];
    previewEl: HTMLElement | null = null;
    blockAnalysis: TaskNoteDidaBlockAnalysis | null = null;
    selectedBlockIndex = -1;
    blockHeader = "> [!didasync]";
    blockRangeType: "day" | "custom" | "today" | "week" | "note" | "all" = "day";
    includeCompleted = true;
    hasNoteDate = false;
    blockBaseDate = "";
    blockStartDate = "";
    blockEndDate = "";
    blockTags = new Set<string>();
    titleQuery = "";
    legacyTitleRule?: string;
    filtersOpen = false;
    blockProjectKeys: string[] = [];

    constructor(app: App, plugin: DidaSyncPlugin, sourceFile: TFile | null = null, action: TaskNoteAction = { mode: "blocks" }) {
        super(app);
        this.plugin = plugin;
        this.sourceFile = sourceFile;
        this.mode = action.mode;
        if (action.mode === "blocks") this.editLine = action.editLine;
    }

    async onOpen() {
        this.modalEl.addClass("dida-task-note-sync-modal-shell");
        const today = this.plugin.taskNoteSyncManager.formatDateOnly(new Date());
        this.targetFile = this.sourceFile || this.app.workspace.getActiveFile();
        const targetContext = this.targetFile instanceof TFile
            ? await this.plugin.taskNoteSyncManager.resolveTargetContext(this.targetFile)
            : null;

        this.rangeType = targetContext?.rangeType || "day";
        this.baseDate = targetContext?.baseDate || today;
        this.startDate = targetContext?.startDate || this.baseDate;
        this.endDate = targetContext?.endDate || this.baseDate;
        if (this.mode === "note") {
            this.createNewFile = this.plugin.settings.taskNoteSyncCreateNewFile;
            this.projectScope = this.plugin.settings.taskNoteSyncProjectScope || "all";
            this.selectedProjectKeys = [...(this.plugin.settings.taskNoteSyncProjectKeys || [])];
            this.render();
            return;
        }
        if (this.targetFile?.extension !== "md") {
            new Notice(this.plugin.t("taskNote.requireMarkdown"));
            this.close();
            return;
        }
        if (this.editLine !== undefined) {
            this.blockAnalysis = await this.plugin.taskNoteSyncManager.analyzeDidaBlocksInFile(this.targetFile);
        }
        this.hasNoteDate = !!targetContext;
        if (this.editLine !== undefined && !this.blockAnalysis?.items.some(item => item.lineIndex === this.editLine)) {
            new Notice(this.plugin.t("taskNote.changed"));
            this.close();
            return;
        }
        this.initializeBlockForm();
        this.render();
    }

    render() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass("dida-task-note-sync-modal");
        const editing = this.selectedBlockIndex >= 0;
        const title = this.mode === "note" ? "taskNote.summaryAction" : editing ? "taskNote.edit" : "taskNote.block.insert";
        const heading = this.mode === "blocks" ? contentEl.createDiv("dida-block-heading") : contentEl;
        heading.createEl("h3", { text: this.plugin.t(title) });
        if (this.mode === "blocks" && this.targetFile) {
            const target = heading.createDiv("dida-todo-target");
            setIcon(target.createSpan(), "file-text");
            target.createSpan({ text: this.targetFile.basename, attr: { title: this.targetFile.path } });
        }

        if (this.mode === "blocks") {
            this.renderBlockMode(contentEl);
        } else {
            this.renderNoteMode(contentEl);
        }

        const buttons = contentEl.createDiv("dida-calendar-buttons");
        buttons.createEl("button", { text: this.plugin.t("common.cancel") }).onclick = () => this.close();
        const action = editing ? "common.save" : "taskNote.insert";
        const syncButton = buttons.createEl("button", {
            text: this.plugin.t(this.mode === "blocks" ? action : "taskNote.submitNote"),
            cls: "mod-cta"
        });
        syncButton.onclick = async () => {
            if (this.mode === "blocks") {
                if (this.contentEl.querySelector<HTMLInputElement>('input[type="date"]:invalid')?.reportValidity() === false) return;
                syncButton.disabled = true;
                try {
                    await this.saveBlockConfig();
                } catch (error) {
                    new Notice(this.plugin.t("taskNote.blocksSyncFailed", { message: String(error) }));
                } finally {
                    syncButton.disabled = false;
                }
                return;
            }

            const range = this.buildRange();
            if (!range) return;
            if (this.projectScope === "custom" && this.selectedProjectKeys.length === 0) {
                new Notice(this.plugin.t("modal.projectPicker.requireOne"));
                return;
            }
            this.close();
            await this.plugin.taskNoteSyncManager.syncTasksToNote({
                range,
                createNewFile: this.createNewFile,
                projectScope: this.projectScope,
                projectKeys: this.getSelectedProjectKeysForSync()
            });
        };
    }

    renderNoteMode(contentEl: HTMLElement) {
        new Setting(contentEl)
            .setName(this.plugin.t("taskNote.range.name"))
            .setDesc(this.plugin.t("taskNote.range.desc"))
            .addDropdown((dropdown) => dropdown
                .addOption("day", this.plugin.t("taskNote.range.day"))
                .addOption("week", this.plugin.t("taskNote.range.week"))
                .addOption("month", this.plugin.t("taskNote.range.month"))
                .addOption("year", this.plugin.t("taskNote.range.year"))
                .addOption("custom", this.plugin.t("taskNote.range.custom"))
                .setValue(this.rangeType)
                .onChange((value) => {
                    this.rangeType = value as TaskNoteSyncRangeType;
                    this.render();
                }));

        if (this.rangeType === "custom") {
            this.addDateInput(contentEl, this.plugin.t("taskNote.date.start"), this.startDate, (value) => {
                this.startDate = value;
                this.updatePreview();
            });
            this.addDateInput(contentEl, this.plugin.t("taskNote.date.end"), this.endDate, (value) => {
                this.endDate = value;
                this.updatePreview();
            });
        } else {
            this.addDateInput(contentEl, this.plugin.t("taskNote.date.base"), this.baseDate, (value) => {
                this.baseDate = value;
                this.updatePreview();
            });
        }

        new Setting(contentEl)
            .setName(this.plugin.t("taskNote.scope.name"))
            .setDesc(this.plugin.t("taskNote.scope.desc"))
            .addDropdown((dropdown) => dropdown
                .addOption("all", this.plugin.t("settings.sync.scope.all"))
                .addOption("visible", this.plugin.t("settings.sync.scope.visible"))
                .addOption("custom", this.plugin.t("settings.sync.scope.custom"))
                .setValue(this.projectScope)
                .onChange(async (value) => {
                    this.projectScope = value as "all" | "visible" | "custom";
                    this.plugin.settings.taskNoteSyncProjectScope = this.projectScope;
                    await this.plugin.saveSettings();
                    this.render();
                }));

        if (this.projectScope === "custom") {
            this.renderProjectPickerEntry(contentEl);
        }

        new Setting(contentEl)
            .setName(this.plugin.t("taskNote.newFile.name"))
            .setDesc(this.plugin.t("taskNote.newFile.desc"))
            .addToggle((toggle) => toggle
                .setValue(this.createNewFile)
                .onChange(async (value) => {
                    this.createNewFile = value;
                    this.plugin.settings.taskNoteSyncCreateNewFile = value;
                    await this.plugin.saveSettings();
                    this.updatePreview();
                }));

        this.previewEl = contentEl.createDiv("dida-task-note-summary-panel");
        this.updatePreview();
    }

    renderBlockMode(contentEl: HTMLElement) {
        this.renderBlockEditor(contentEl.createDiv("dida-task-note-block-editor"));
    }

    renderBlockEditor(contentEl: HTMLElement) {
        const prefix = this.blockHeader.match(/^>\s*\[![^\]]+\][-+]?|^#{1,6}(?= )/)?.[0] || "";
        new Setting(contentEl)
            .setName(this.plugin.t("taskNote.block.title.name"))
            .addText(input => input.setValue(this.blockHeader.slice(prefix.length).trim())
                .setPlaceholder(this.plugin.t("taskNote.titlePlaceholder"))
                .onChange(value => { this.blockHeader = (prefix + " " + value).trim(); }));

        new Setting(contentEl)
            .setName(this.plugin.t("taskNote.block.range.name"))
            .addDropdown((dropdown) => dropdown
                .addOption("all", this.plugin.t("taskNote.allPending"))
                .addOption("note", this.plugin.t("taskActions.noteRange"))
                .addOption("today", this.plugin.t("taskNote.today"))
                .addOption("week", this.plugin.t("taskNote.week"))
                .addOption("day", this.plugin.t("taskNote.fixed"))
                .addOption("custom", this.plugin.t("taskNote.range.custom"))
                .setValue(this.blockRangeType)
                .onChange((value) => {
                    this.blockRangeType = value as typeof this.blockRangeType;
                    this.render();
                }));

        if (this.blockRangeType === "custom" || this.blockRangeType === "day") {
            const dates = contentEl.createDiv("dida-block-dates");
            const addDate = (label: string, value: string, change: (value: string) => void) => {
                const input = dates.createEl("input", { type: "date", attr: { "aria-label": label } });
                input.value = value;
                input.required = true;
                input.oninput = () => { if (input.value) change(input.value); };
            };
            if (this.blockRangeType === "day") {
                addDate(this.plugin.t("taskNote.date.blockBase"), this.blockBaseDate, value => {
                    this.blockBaseDate = this.blockStartDate = this.blockEndDate = value;
                });
            } else {
                addDate(this.plugin.t("taskNote.date.blockStart"), this.blockStartDate, value => this.blockStartDate = value);
                dates.createSpan({ text: "–" });
                addDate(this.plugin.t("taskNote.date.blockEnd"), this.blockEndDate, value => this.blockEndDate = value);
            }
        }

        this.renderBlockLists(contentEl);

        if (this.blockRangeType !== "all") {
            new Setting(contentEl)
                .setName(this.plugin.t("taskNote.includeCompleted"))
                .addToggle(toggle => toggle.setValue(this.includeCompleted).onChange(value => { this.includeCompleted = value; }));
        }

        this.renderBlockFilters(contentEl);
    }

    private renderBlockLists(container: HTMLElement) {
        const lists = container.createEl("details", { cls: "dida-block-lists" });
        const row = lists.createEl("summary");
        row.createSpan({ text: this.plugin.t("taskNote.block.scope.name") });
        const value = row.createSpan();
        const preview = value.createSpan();
        setIcon(value.createSpan(), "chevron-down");
        const choices = lists.createDiv("dida-block-choices");
        const all = this.plugin.t("settings.sync.scope.all");
        const options = new Map(this.getProjectOptions().map(project => [
            this.plugin.getProjectFilterKey(project.id, project.name), this.plugin.getProjectDisplayName(project.name)
        ]));
        for (const key of this.blockProjectKeys) {
            if (!options.has(key)) options.set(key, this.getProjectNameForFilterKey(key));
        }
        const checks = new Map<string, HTMLInputElement>();
        const update = () => {
            const label = this.blockProjectKeys.length ? this.blockProjectKeys.map(key => options.get(key)).join(this.plugin.t("taskNote.projectsJoin")) : all;
            preview.setText(label);
            preview.title = label;
            for (const [key, input] of checks) input.checked = key ? this.blockProjectKeys.includes(key) : !this.blockProjectKeys.length;
        };
        const addOption = (key: string, name: string) => {
            const label = choices.createEl("label");
            const check = label.createEl("input", { type: "checkbox" });
            label.createSpan({ text: name });
            checks.set(key, check);
            check.onchange = () => {
                if (!key) this.blockProjectKeys = [];
                else if (check.checked) this.blockProjectKeys.push(key);
                else this.blockProjectKeys = this.blockProjectKeys.filter(item => item !== key);
                update();
            };
        };
        addOption("", all);
        options.forEach((name, key) => addOption(key, name));
        update();
    }

    private renderBlockFilters(contentEl: HTMLElement) {
        const details = contentEl.createEl("details", { cls: "dida-block-filters" });
        const summary = details.createEl("summary");
        const updateLabel = () => {
            const filters = [...this.blockTags].map(tag => "#" + tag);
            if (this.titleQuery.trim()) filters.push(this.titleQuery.trim());
            if (this.legacyTitleRule) filters.push(this.plugin.t("taskNote.legacyRule"));
            summary.setText(details.open || !filters.length ? this.plugin.t("taskNote.filters") : filters.join("  ·  "));
        };
        details.open = this.filtersOpen;
        const tagRow = details.createDiv("dida-block-tag-row");
        const tagLabel = tagRow.createEl("label", { text: this.plugin.t("taskNote.tags") });
        const tagControl = tagRow.createDiv();
        const field = tagControl.createDiv("dida-block-tag-field");
        const selected = field.createDiv("dida-block-selected");
        const search = field.createEl("input", { type: "search" });
        search.setAttribute("aria-label", this.plugin.t("taskNote.findTag"));
        field.onclick = event => { if (event.target === field) search.focus(); };
        tagLabel.onclick = () => search.focus();
        const chips = tagControl.createDiv("dida-block-tags");
        const tags = new Set([...this.blockTags, ...this.plugin.settings.tasks.flatMap(task => task.tags || [])]);
        const showTags = () => {
            chips.empty();
            const query = search.value.trim().replace(/^#/, "");
            const options = [...tags].filter(tag => tag.toLowerCase().includes(query.toLowerCase()));
            if (query && !options.some(tag => tag.toLowerCase() === query.toLowerCase())) options.push(query);
            const active = new Set([...this.blockTags].map(tag => tag.toLowerCase()));
            for (const tag of options) {
                if (active.has(tag.toLowerCase())) continue;
                chips.createEl("button", { text: "#" + tag }).onclick = () => {
                    tags.add(tag);
                    this.blockTags.add(tag);
                    search.value = "";
                    renderSelection();
                    search.focus();
                };
            }
        };
        const remove = (tag: string) => {
            this.blockTags.delete(tag);
            renderSelection();
            search.focus();
        };
        const renderSelection = () => {
            selected.empty();
            for (const tag of this.blockTags) {
                const chip = selected.createEl("button", { text: "#" + tag });
                chip.setAttribute("aria-label", this.plugin.t("taskNote.removeTag", { tag }));
                setIcon(chip.createSpan(), "x");
                chip.onclick = () => remove(tag);
            }
            search.placeholder = this.blockTags.size ? "" : this.plugin.t("taskNote.findTag");
            updateLabel();
            showTags();
        };
        search.onkeydown = event => {
            if (event.isComposing || event.repeat) return;
            if (event.key === "Backspace" && !search.value && this.blockTags.size) {
                event.preventDefault();
                remove([...this.blockTags].pop()!);
            } else if (event.key === "Enter" && search.value.trim()) {
                event.preventDefault();
                chips.querySelector("button")?.click();
            }
        };
        let requested = false;
        details.ontoggle = async () => {
            if (!details.isConnected) return;
            this.filtersOpen = details.open;
            updateLabel();
            if (!details.open || requested || !this.plugin.settings.taskNoteSyncUseRemoteQuery) return;
            const config = this.buildBlockConfig();
            const range = parseDidaSyncRange(config.range, this.plugin.settings.taskNoteSyncWeekStart);
            if (!range) return;
            requested = true;
            try {
                const tasks = await this.plugin.taskNoteSyncManager.getTasksForRange(
                    range, config.projects, config.projects.length ? "custom" : "all", true, config.includeCompleted
                );
                for (const task of tasks) task.tags?.forEach(tag => tags.add(tag));
                if (details.isConnected) showTags();
            } catch {
                // Suggestions are optional; cached tags and manual input remain available.
                requested = false;
            }
        };
        search.oninput = showTags;
        renderSelection();
        const title = new Setting(details).setName(this.plugin.t("taskNote.taskTitle"));
        const showKeyword = () => title.addText(input => input
            .setPlaceholder(this.plugin.t("taskNote.contains"))
            .setValue(this.titleQuery)
            .onChange(value => {
                this.titleQuery = value;
                updateLabel();
            }));
        if (this.legacyTitleRule) {
            title.addButton(button => button.setButtonText(this.plugin.t("taskNote.legacyRule")).onClick(() => {
                this.legacyTitleRule = undefined;
                button.buttonEl.remove();
                showKeyword();
                title.controlEl.querySelector("input")?.focus();
                updateLabel();
            }));
        } else {
            showKeyword();
        }
    }

    initializeBlockForm() {
        this.selectedBlockIndex = this.blockAnalysis?.items.findIndex(item => item.lineIndex === this.editLine) ?? -1;
        this.loadBlockFormFromSelection();
    }

    loadBlockFormFromSelection() {
        const item = this.blockAnalysis?.items[this.selectedBlockIndex];
        this.includeCompleted = item?.config.includeCompleted !== false;
        this.blockBaseDate = this.baseDate;
        if (!item) {
            this.blockHeader = (this.plugin.settings.taskNoteSyncTargetBlockHeader || "> [!todo]").trim();
            this.blockStartDate = this.startDate;
            this.blockEndDate = this.endDate;
            this.blockRangeType = !this.hasNoteDate ? "today" : this.startDate === this.endDate ? "day" : "custom";
            this.blockProjectKeys = [];
            return;
        }

        this.blockHeader = item.header || this.blockHeader;
        const rawRange = item.config.range || this.blockBaseDate;
        const rangeParts = rawRange.split("~").map((part) => part.trim()).filter(Boolean);
        const hasValidRangeStart = /^\d{4}-\d{2}-\d{2}$/.test(rangeParts[0] || "");
        const range = hasValidRangeStart
            ? this.plugin.taskNoteSyncManager.createRange(
                rangeParts.length > 1 ? "custom" : "day",
                rangeParts[0],
                rangeParts[1]
            )
            : this.plugin.taskNoteSyncManager.createRange("day", this.blockBaseDate);
        this.blockRangeType = rawRange === "all" || rawRange === "today" || rawRange === "week" || rawRange === "note" ? rawRange : range.startDate === range.endDate ? "day" : "custom";
        this.blockBaseDate = range.startDate;
        this.blockStartDate = range.startDate;
        this.blockEndDate = range.endDate;
        this.blockProjectKeys = (item.config.projects || []).map((project) => this.getProjectFilterKeyForConfigProject(project));
        this.blockTags = new Set(item.config.tags);
        this.titleQuery = item.config.titleContains || "";
        this.legacyTitleRule = item.config.titleRegex;
        this.filtersOpen = !!this.legacyTitleRule || !!this.titleQuery || this.blockTags.size > 0;
    }

    buildBlockConfig(): DidaSyncBlockConfig {
        const range = this.blockRangeType === "custom"
            ? this.plugin.taskNoteSyncManager.createRange("custom", this.blockStartDate, this.blockEndDate)
            : this.plugin.taskNoteSyncManager.createRange("day", this.blockBaseDate);
        return {
            blockId: this.blockAnalysis?.items[this.selectedBlockIndex]?.config.blockId,
            excludedIds: this.blockAnalysis?.items[this.selectedBlockIndex]?.config.excludedIds,
            includeCompleted: this.blockRangeType !== "all" && this.includeCompleted,
            tags: [...this.blockTags],
            ...(this.legacyTitleRule ? { titleRegex: this.legacyTitleRule } : { titleContains: this.titleQuery.trim() }),
            range: this.blockRangeType === "all" || this.blockRangeType === "today" || this.blockRangeType === "week" || this.blockRangeType === "note" ? this.blockRangeType
                : range.startDate === range.endDate ? range.startDate : `${range.startDate}~${range.endDate}`,
            projects: [...this.blockProjectKeys]
        };
    }

    async saveBlockConfig() {
        if (!(this.targetFile instanceof TFile)) {
            new Notice(this.plugin.t("taskNote.requireMarkdown"));
            return;
        }
        await this.plugin.taskNoteSyncManager.saveDidaBlockConfigInFile(this.targetFile, {
            expectedDeclaration: this.blockAnalysis?.items[this.selectedBlockIndex]?.declaration,
            blockIndex: this.selectedBlockIndex >= 0 ? this.selectedBlockIndex : undefined,
            header: this.blockHeader,
            config: this.buildBlockConfig()
        });
        this.close();
    }

    getProjectNameForFilterKey(key: string): string {
        const projects = this.getProjectOptions();
        const matched = projects.find((project) =>
            this.plugin.getProjectFilterKeyAliases(project.id, project.name).includes(this.normalizeConfigProjectKey(key))
        );
        if (matched?.name) return matched.name;
        if (key.startsWith("name:")) return key.substring(5);
        return key;
    }

    getProjectFilterKeyForConfigProject(projectKey: string): string {
        const normalized = this.normalizeConfigProjectKey(projectKey);
        const matched = this.getProjectOptions().find((project) =>
            this.plugin.getProjectFilterKeyAliases(project.id, project.name).includes(normalized)
        );
        return matched ? this.plugin.getProjectFilterKey(matched.id, matched.name) : normalized;
    }

    normalizeConfigProjectKey(projectKey: string): string {
        const trimmed = (projectKey || "").trim();
        return /^(id|name):/.test(trimmed) ? trimmed : `name:${trimmed}`;
    }

    addDateInput(containerEl: HTMLElement, name: string, value: string, onChange: (value: string) => void) {
        new Setting(containerEl)
            .setName(name)
            .addButton((button) => {
                button.setIcon("calendar");
                button.setButtonText(value || this.plugin.t("completed.chooseDate"));
                button.onClick(() => {
                    new DatePickerModal(
                        this.app,
                        value || null,
                        (date) => {
                            if (!date) return;
                            const nextValue = this.plugin.taskNoteSyncManager.formatDateOnly(date);
                            onChange(nextValue);
                            this.render();
                        },
                        button.buttonEl,
                        this.plugin,
                        null,
                        { dateOnly: true }
                    ).open();
                });
            });
    }

    renderProjectPickerEntry(containerEl: HTMLElement) {
        const projects = this.getProjectOptions();
        if (projects.length === 0) {
            const empty = containerEl.createDiv("dida-settings-info");
            empty.setText(this.plugin.t("modal.projectPicker.empty"));
            return;
        }

        new Setting(containerEl)
            .setName(this.plugin.t("settings.sync.scope.custom"))
            .setDesc(this.plugin.t("taskNote.projectsCount", { selected: this.selectedProjectKeys.length, total: projects.length }))
            .addButton((button) => button
                .setButtonText(this.plugin.t("settings.sync.projects.button"))
                .onClick(() => {
                    new TaskNoteProjectPickerModal(this.app, this.plugin, this.selectedProjectKeys, (keys) => {
                        this.selectedProjectKeys = keys;
                        this.updatePreview();
                    }).open();
                }));
    }

    getProjectOptions(): ProjectCatalogEntry[] {
        return this.plugin.getAvailableProjectConfigs()
            .filter((project) => this.plugin.settings.showArchivedProjects || !project.isArchived);
    }

    getSelectedProjectKeysForSync() {
        if (this.projectScope === "all") return [];
        if (this.projectScope === "visible") {
            return this.getProjectOptions()
                .filter((project) => this.plugin.isProjectVisible(project.id, project.name))
                .map((project) => this.plugin.getProjectFilterKey(project.id, project.name));
        }
        return [...this.selectedProjectKeys];
    }

    buildRange() {
        if (this.rangeType === "custom") {
            if (!this.startDate || !this.endDate) {
                new Notice(this.plugin.t("taskNote.requireRange"));
                return null;
            }
            return this.plugin.taskNoteSyncManager.createRange("custom", this.startDate, this.endDate);
        }

        if (!this.baseDate) {
            new Notice(this.plugin.t("taskNote.requireBaseDate"));
            return null;
        }
        return this.plugin.taskNoteSyncManager.createRange(this.rangeType, this.baseDate);
    }

    renderSummaryItem(containerEl: HTMLElement, label: string, value: string, extraClass: string = "") {
        const item = containerEl.createDiv({ cls: `dida-task-note-summary-item ${extraClass}`.trim() });
        item.createDiv({ cls: "dida-task-note-summary-label", text: label });
        item.createDiv({ cls: "dida-task-note-summary-value", text: value });
    }

    updatePreview() {
        if (!this.previewEl) return;
        if (this.rangeType === "custom" && (!this.startDate || !this.endDate)) {
            this.previewEl.setText(this.plugin.t("taskNote.invalidDate"));
            return;
        }
        if (this.rangeType !== "custom" && !this.baseDate) {
            this.previewEl.setText(this.plugin.t("taskNote.invalidDate"));
            return;
        }

        const range = this.rangeType === "custom"
            ? this.plugin.taskNoteSyncManager.createRange("custom", this.startDate, this.endDate)
            : this.plugin.taskNoteSyncManager.createRange(this.rangeType, this.baseDate);

        const filePath = this.plugin.taskNoteSyncManager.buildTargetFilePath(range);
        const fileMode = this.createNewFile ? this.plugin.t("taskNote.file.newFile") : this.plugin.t("taskNote.file.reuse");
        const projectLabel = this.getProjectScopePreviewText();
        this.previewEl.empty();
        this.renderSummaryItem(this.previewEl, this.plugin.t("taskNote.summary.taskRange"), this.plugin.t("taskNote.taskRangeValue", { start: range.startDate, end: range.endDate }));
        this.renderSummaryItem(this.previewEl, this.plugin.t("taskNote.summary.scope"), projectLabel);
        this.renderSummaryItem(this.previewEl, this.plugin.t("taskNote.summary.writeMode"), fileMode);
        this.renderSummaryItem(this.previewEl, this.plugin.t("taskNote.summary.target"), filePath, "dida-task-note-summary-item--path");
    }

    getProjectScopePreviewText() {
        if (this.projectScope === "all") return this.plugin.t("settings.sync.scope.all");
        const keys = this.getSelectedProjectKeysForSync();
        if (this.projectScope === "visible") return this.plugin.t("taskNote.scope.visibleCount", { count: keys.length });
        const names = this.getProjectOptions()
            .filter((project) => keys.includes(this.plugin.getProjectFilterKey(project.id, project.name)))
            .map((project) => this.plugin.getProjectDisplayName(project.name));
        return names.length > 0 ? names.join(this.plugin.t("taskNote.projectsJoin")) : this.plugin.t("taskNote.noneSelected");
    }

    onClose() {
        this.contentEl.empty();
    }
}
