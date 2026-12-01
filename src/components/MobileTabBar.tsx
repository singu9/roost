import { t } from "../i18n";
import { appSection, mobileView, setAppSection, setMobileView, type MobileView } from "../layout";
import { leftPane } from "../panes";
import { Icon, type IconName } from "./Icon";

type Tab = { view: MobileView; icon: IconName; label: "tabMenu" | "tabNotes" | "tabEditor" | "tabDrive"; drive?: boolean };
const TABS: Tab[] = [
  { view: "nav", icon: "folder", label: "tabMenu" },
  { view: "list", icon: "notes", label: "tabNotes" },
  { view: "editor", icon: "edit", label: "tabEditor" },
  { view: "list", icon: "drive", label: "tabDrive", drive: true },
];

/** Bottom tab bar on phones: switch freely between menu (folders/tags), notes list and editor. */
export function MobileTabBar() {
  const current = mobileView.value;
  const drive = appSection.value === "drive";
  const hasNote = !!leftPane.value.noteId;
  const isActive = (tab: Tab) =>
    tab.view === "nav" ? current === "nav" : tab.drive ? drive && current !== "nav" : !drive && current === tab.view;
  return (
    <nav class="mobile-tabbar" aria-label="Roost">
      {TABS.map((tab) => (
        <button
          key={tab.label}
          class={isActive(tab) ? "tab active" : "tab"}
          aria-current={isActive(tab) ? "page" : undefined}
          onClick={() => {
            if (tab.view !== "nav") setAppSection(tab.drive ? "drive" : "notes");
            setMobileView(tab.view);
          }}
        >
          <Icon name={tab.icon} size={22} />
          <span class="tab-label">{t(tab.label)}</span>
          {tab.view === "editor" && hasNote && !isActive(tab) && <span class="tab-dot" aria-hidden="true" />}
        </button>
      ))}
    </nav>
  );
}
