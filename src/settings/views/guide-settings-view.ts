import { App, Platform, Setting, setIcon } from "obsidian";
import DidaSyncPlugin from "../../main";
import { AbstractSettingsView } from "./abstract-settings-view";

const REPO = "https://github.com/CYZice/Obsidian-DidaSync";

export class GuideSettingsView extends AbstractSettingsView {
    constructor(app: App, plugin: DidaSyncPlugin) {
        super(app, plugin);
    }

    render(containerEl: HTMLElement): void {
        const support = containerEl.createDiv("dida-guide-support");
        const copy = support.createDiv();
        copy.createEl("strong", { text: this.t("settings.guide.support") });
        copy.createDiv({ text: this.t("settings.guide.intro") });
        const links = copy.createDiv("dida-guide-feedback");
        const attr = { target: "_blank", rel: "noopener noreferrer" };
        links.createEl("a", { text: this.t("settings.guide.bug"), href: REPO + "/issues/new?title=%5BBug%5D%20", attr });
        links.createEl("a", { text: this.t("settings.guide.request"), href: REPO + "/issues/new?title=%5BFeature%5D%20", attr });
        const star = support.createEl("a", { cls: "dida-guide-star", href: REPO, attr });
        setIcon(star.createSpan(), "star");
        star.createSpan({ text: "Star DidaSync" });

        containerEl.createEl("h3", { text: this.t("settings.guide.title") });
        this.addGuideItem(containerEl, this.t("settings.guide.start.name"), this.t("settings.guide.start.desc"), this.t("settings.guide.goOauth"), () => this.plugin.settingTab.openTab("oauth"));
        this.addGuideItem(containerEl, this.t("settings.guide.markdown.name"), this.t("settings.guide.markdown.desc"), this.t("settings.guide.goSync"), () => this.plugin.settingTab.openTab("sync"));
        this.addGuideItem(containerEl, this.t("settings.guide.notesToDaily.name"), this.t("settings.guide.notesToDaily.desc"), this.t("settings.guide.goSync"), () => this.plugin.settingTab.openTab("sync"));
        this.addGuideItem(containerEl, this.t("settings.guide.didaNotes.name"), this.t("settings.guide.didaNotes.desc"), this.t("settings.guide.goSync"), () => this.plugin.settingTab.openTab("sync"));
        this.addGuideItem(containerEl, this.t("settings.guide.schedule.name"), this.t("settings.guide.schedule.desc"), this.t("settings.guide.goViews"), () => this.plugin.settingTab.openTab("ui"));
        this.addGuideItem(containerEl, this.t("settings.guide.ai.name"), this.t("settings.guide.ai.desc"), this.t("settings.guide.goMcp"), () => this.plugin.settingTab.openTab("mcp"), true);

        const language = this.plugin.getUiLanguage() === "zh" ? "ZH" : "EN";
        containerEl.createEl("a", { text: this.t("settings.guide.openFullGuide"),
            href: REPO + "/blob/main/docs/USER_GUIDE_" + language + ".md", cls: "dida-settings-guide-link", attr });
    }

    private addGuideItem(containerEl: HTMLElement, name: string, description: string, buttonText: string, onClick: () => void, desktopOnly = false): void {
        const setting = new Setting(containerEl)
            .setName(name)
            .setDesc(desktopOnly && Platform.isMobile ? `${description}${this.t("settings.guide.mcpDesktopOnly")}` : description);
        if (!desktopOnly || !Platform.isMobile) {
            setting.addButton((button) => button.setButtonText(buttonText).onClick(onClick));
        }
    }
}
