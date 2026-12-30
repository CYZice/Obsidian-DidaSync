import { App } from "obsidian";
import DidaSyncPlugin from "../main";
import { RRuleParser } from "../core/RRuleParser";
import { formatWeekdayNarrow, MessageKey, MessageParams, ResolvedLanguage, translateDefault, weekdayDate } from "../i18n";

const weekdays = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

export class CompactRepeatSettings {
    private static activePanels = new WeakMap<Document, CompactRepeatSettings>();

    static activeWithin(owner: HTMLElement | null): CompactRepeatSettings | undefined {
        if (!owner) return;
        const panel = this.activePanels.get(owner.ownerDocument);
        if (panel?.triggerElement && owner.contains(panel.triggerElement)) return panel;
    }

    app: App;
    plugin: DidaSyncPlugin | null;
    onRepeatSet: (rrule: string) => void;
    triggerElement: HTMLElement | null;
    repeatType: string;
    interval: number;
    weekDay: number;
    monthDay: number;
    month: number;
    overlay: HTMLElement | null = null;
    container: HTMLElement | null = null;
    escapeHandler: ((e: KeyboardEvent) => void) | null = null;
    private initialSelection: string;
    private explicitlyCleared = false;

    constructor(app: App, plugin: DidaSyncPlugin | null, onRepeatSet: (rrule: string) => void, triggerElement: HTMLElement | null = null, private initialRule = "") {
        this.app = app;
        this.plugin = plugin;
        this.onRepeatSet = onRepeatSet;
        this.triggerElement = triggerElement;
        const rule = RRuleParser.parseRRule(initialRule);
        const frequency = rule.FREQ?.toLowerCase();
        this.repeatType = ["daily", "weekly", "monthly", "yearly"].includes(frequency) ? frequency : "none";
        this.interval = Number(rule.INTERVAL) || 1;
        this.weekDay = Math.max(0, weekdays.indexOf(rule.BYDAY?.split(",")[0]));
        this.monthDay = Number(rule.BYMONTHDAY?.split(",")[0]) || 1;
        this.month = Number(rule.BYMONTH?.split(",")[0]) || 1;
        this.initialSelection = this.repeatType === "none" ? "" : this.generateRRule();
    }

    private t(key: MessageKey, params?: MessageParams): string {
        return this.plugin ? this.plugin.t(key, params) : translateDefault(key, params);
    }

    private getLanguage(): ResolvedLanguage {
        return this.plugin ? this.plugin.getUiLanguage() : "en";
    }

    show() {
        const ownerDocument = this.getDocument();
        CompactRepeatSettings.activePanels.get(ownerDocument)?.close();
        this.createOverlay();
        this.createContainer();
        ownerDocument.body.appendChild(this.overlay!);
        this.renderContent();
        this.addEventListeners();
        CompactRepeatSettings.activePanels.set(ownerDocument, this);
        this.overlay!.classList.add("show");
        this.focusSelectedType();
    }

    private getDocument(): Document {
        return this.triggerElement?.ownerDocument || document;
    }

    close() {
        const ownerDocument = this.getDocument();
        if (CompactRepeatSettings.activePanels.get(ownerDocument) === this) {
            CompactRepeatSettings.activePanels.delete(ownerDocument);
        }
        if (this.escapeHandler) {
            ownerDocument.removeEventListener("keydown", this.escapeHandler, true);
            this.escapeHandler = null;
        }
        this.overlay?.remove();
        this.overlay = null;
        this.container = null;
    }

    private dismiss() {
        this.close();
        this.triggerElement?.focus({ preventScroll: true });
    }

    private focusSelectedType() {
        this.container?.querySelector<HTMLElement>(".dida-compact-repeat-type-btn.active")?.focus({ preventScroll: true });
    }

    createOverlay() {
        this.overlay = this.getDocument().createElement("div");
        this.overlay.className = "dida-compact-repeat-overlay";
    }

    createContainer() {
        this.container = document.createElement("div");
        this.container.className = "dida-compact-repeat-container";
        this.overlay!.appendChild(this.container);
    }

    positionContainer() {
        if (!this.container || !this.triggerElement) return;
        const viewport = this.getDocument().defaultView!;
        const margin = 8;
        const gap = 6;
        const rect = this.triggerElement.getBoundingClientRect();

        // 面板宽度尽量和按钮一致（280–340 之间），更像贴着按钮展开的菜单
        const targetWidth = Math.min(340, Math.max(280, rect.width));
        this.container.setCssStyles({ width: `${targetWidth}px` });

        const containerRect = this.container.getBoundingClientRect();
        const width = containerRect.width || targetWidth;
        const height = containerRect.height || 0;

        // 像下拉菜单一样贴着按钮：优先在按钮上方弹出，上方放不下再落到下方
        let top = rect.top - height - gap;
        if (top < margin) top = rect.bottom + gap;
        top = Math.max(margin, Math.min(top, viewport.innerHeight - height - margin));

        // 水平居中对齐按钮，超出视口时夹住
        let left = rect.left + (rect.width - width) / 2;
        left = Math.max(margin, Math.min(left, viewport.innerWidth - width - margin));

        this.container.setCssStyles({
            position: "fixed",
            top: `${top}px`,
            left: `${left}px`,
            zIndex: "10001"
        });
    }

    renderContent() {
        if (!this.container) return;
        this.container.empty();

        const title = document.createElement("div");
        title.className = "dida-compact-repeat-title";
        title.textContent = this.t("repeat.title");
        this.container.appendChild(title);

        const typesDiv = document.createElement("div");
        typesDiv.className = "dida-compact-repeat-types";

        [
            { value: "none", label: this.t("repeat.none") },
            { value: "daily", label: this.t("repeat.daily") },
            { value: "weekly", label: this.t("repeat.weekly") },
            { value: "monthly", label: this.t("repeat.monthly") },
            { value: "yearly", label: this.t("repeat.yearly") }
        ].forEach((item) => {
            const btn = document.createElement("button");
            btn.className = "dida-compact-repeat-type-btn";
            if (item.value === this.repeatType) btn.classList.add("active");
            btn.textContent = item.label;
            btn.onclick = () => this.selectType(item.value);
            typesDiv.appendChild(btn);
        });

        this.container.appendChild(typesDiv);
        if (this.repeatType !== "none") this.renderDetails();

        const btnsDiv = document.createElement("div");
        btnsDiv.className = "dida-compact-repeat-buttons";

        const cancelBtn = document.createElement("button");
        cancelBtn.className = "dida-compact-repeat-btn cancel";
        cancelBtn.textContent = this.t("common.cancel");
        cancelBtn.onclick = () => this.dismiss();

        const confirmBtn = document.createElement("button");
        confirmBtn.className = "dida-compact-repeat-btn confirm";
        confirmBtn.textContent = this.t("common.confirm");
        confirmBtn.onclick = () => this.confirm();

        btnsDiv.append(cancelBtn, confirmBtn);
        this.container.appendChild(btnsDiv);
        this.positionContainer();
    }

    renderDetails() {
        if (!this.container) return;
        const details = this.container.querySelector(".dida-compact-repeat-details");
        if (details) details.remove();

        const newDetails = document.createElement("div");
        newDetails.className = "dida-compact-repeat-details";

        switch (this.repeatType) {
            case "daily":
                this.renderDailyDetails(newDetails);
                break;
            case "weekly":
                this.renderWeeklyDetails(newDetails);
                break;
            case "monthly":
                this.renderMonthlyDetails(newDetails);
                break;
            case "yearly":
                this.renderYearlyDetails(newDetails);
                break;
        }

        const btnsDiv = this.container.querySelector(".dida-compact-repeat-buttons");
        this.container.insertBefore(newDetails, btnsDiv);
    }

    renderDailyDetails(container: HTMLElement) {
        const div = document.createElement("div");
        div.className = "dida-compact-interval-container";
        div.createEl("label", { text: this.t("repeat.every") });
        const input = div.createEl("input", {
            type: "number",
            cls: "interval-input"
        }) as HTMLInputElement;
        input.min = "1";
        input.max = "365";
        input.value = String(this.interval);
        div.createEl("label", { text: this.t("repeat.dailySuffix") });
        input.onchange = () => {
            this.interval = parseInt(input.value, 10) || 1;
        };
        container.appendChild(div);
    }

    renderWeeklyDetails(container: HTMLElement) {
        const div = document.createElement("div");
        div.className = "dida-compact-interval-container";
        div.createEl("label", { text: this.t("repeat.every") });
        const input = div.createEl("input", {
            type: "number",
            cls: "interval-input"
        }) as HTMLInputElement;
        input.min = "1";
        input.max = "52";
        input.value = String(this.interval);
        div.createEl("label", { text: this.t("repeat.weeklySuffix") });
        input.onchange = () => {
            this.interval = parseInt(input.value, 10) || 1;
        };
        container.appendChild(div);

        const weekDiv = document.createElement("div");
        weekDiv.className = "dida-compact-weekday-container";
        const language = this.getLanguage();
        for (let index = 0; index < 7; index++) {
            const btn = document.createElement("button");
            btn.className = "dida-compact-weekday-btn";
            btn.textContent = formatWeekdayNarrow(weekdayDate(index), language);
            if (index === this.weekDay) btn.classList.add("active");
            btn.onclick = () => {
                weekDiv.querySelectorAll(".dida-compact-weekday-btn").forEach((item) => item.classList.remove("active"));
                btn.classList.add("active");
                this.weekDay = index;
            };
            weekDiv.appendChild(btn);
        }
        container.appendChild(weekDiv);
    }

    renderMonthlyDetails(container: HTMLElement) {
        const div = document.createElement("div");
        div.className = "dida-compact-interval-container";
        div.createEl("label", { text: this.t("repeat.every") });
        const intervalInput = div.createEl("input", {
            type: "number",
            cls: "interval-input"
        }) as HTMLInputElement;
        intervalInput.min = "1";
        intervalInput.max = "12";
        intervalInput.value = String(this.interval);
        div.createEl("label", { text: this.t("repeat.compactMonthlyMid") });
        const dayInput = div.createEl("input", {
            type: "number",
            cls: "day-input"
        }) as HTMLInputElement;
        dayInput.min = "1";
        dayInput.max = "31";
        dayInput.value = String(this.monthDay);
        div.createEl("label", { text: this.t("repeat.compactDayTail") });
        intervalInput.onchange = () => {
            this.interval = parseInt(intervalInput.value, 10) || 1;
        };
        dayInput.onchange = () => {
            this.monthDay = parseInt(dayInput.value, 10) || 1;
        };
        container.appendChild(div);
    }

    renderYearlyDetails(container: HTMLElement) {
        const div = document.createElement("div");
        div.className = "dida-compact-interval-container";
        div.createEl("label", { text: this.t("repeat.every") });
        const intervalInput = div.createEl("input", {
            type: "number",
            cls: "interval-input"
        }) as HTMLInputElement;
        intervalInput.min = "1";
        intervalInput.max = "10";
        intervalInput.value = String(this.interval);
        div.createEl("label", { text: this.t("repeat.compactYearlyMid") });
        const monthInput = div.createEl("input", {
            type: "number",
            cls: "month-input"
        }) as HTMLInputElement;
        monthInput.min = "1";
        monthInput.max = "12";
        monthInput.value = String(this.month);
        div.createEl("label", { text: this.t("repeat.compactMonthMid") });
        const dayInput = div.createEl("input", {
            type: "number",
            cls: "day-input"
        }) as HTMLInputElement;
        dayInput.min = "1";
        dayInput.max = "31";
        dayInput.value = String(this.monthDay);
        div.createEl("label", { text: this.t("repeat.compactDayTail") });

        intervalInput.onchange = () => {
            this.interval = parseInt(intervalInput.value, 10) || 1;
        };
        monthInput.onchange = () => {
            this.month = parseInt(monthInput.value, 10) || 1;
        };
        dayInput.onchange = () => {
            this.monthDay = parseInt(dayInput.value, 10) || 1;
        };
        container.appendChild(div);
    }

    selectType(type: string) {
        this.repeatType = type;
        this.explicitlyCleared = type === "none";
        this.renderContent();
        this.focusSelectedType();
    }

    addEventListeners() {
        if (!this.overlay) return;
        this.overlay.onclick = (e) => {
            e.stopPropagation();
            if (e.target === this.overlay) this.dismiss();
        };
        this.escapeHandler = (e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopImmediatePropagation();
            this.dismiss();
        };
        this.getDocument().addEventListener("keydown", this.escapeHandler, true);
    }

    confirm() {
        const selection = this.repeatType === "none" ? "" : this.generateRRule();
        this.onRepeatSet(!this.explicitlyCleared && selection === this.initialSelection ? this.initialRule : selection);
        this.dismiss();
    }

    generateRRule() {
        let rrule = "RRULE:";
        switch (this.repeatType) {
            case "daily":
                rrule += `FREQ=DAILY;INTERVAL=${this.interval}`;
                break;
            case "weekly":
                rrule += `FREQ=WEEKLY;WKST=SU;INTERVAL=${this.interval};BYDAY=${weekdays[this.weekDay]}`;
                break;
            case "monthly":
                rrule += `FREQ=MONTHLY;INTERVAL=${this.interval};BYMONTHDAY=${this.monthDay}`;
                break;
            case "yearly":
                rrule += `FREQ=YEARLY;INTERVAL=${this.interval};BYMONTH=${this.month};BYMONTHDAY=${this.monthDay}`;
                break;
        }
        return rrule;
    }
}
