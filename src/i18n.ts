import { signal } from "@preact/signals";

export type Locale = "zh-TW" | "en";

const en = {
  tagline: "Private markdown notepad and file drive on Cloudflare Workers",
  signIn: "Sign in",
  signingIn: "Signing in…",
  username: "Username",
  password: "Password",
  invalidCredentials: "Invalid username or password",
  serverMisconfigured: "Server is missing its login: set the ADMIN_USERNAME and ADMIN_PASSWORD secrets on the Worker (.dev.vars locally)",
  loginFailed: "Sign-in failed, please try again",
  signOut: "Sign out",
  language: "Language",
  theme: "Theme",
  light: "Light",
  dark: "Dark",
  system: "System",
  accentColor: "Accent color",
  settings: "Settings",
  cancel: "Cancel",
  apply: "Apply",
  folders: "Folders",
  notesLabel: "Notes",
  showNoteList: "Show notes list",
  hideNoteList: "Hide notes list",
  purge: "Delete forever",
  purgeConfirm: "Permanently delete this note? This cannot be undone.",
  allNotes: "All notes",
  trash: "Trash",
  newNote: "New note",
  newFolder: "New folder",
  folderNamePrompt: "Folder name…",
  folderRenamePrompt: "Rename folder",
  renameFolder: "Rename folder",
  moveToFolder: "Move to folder",
  noFolder: "No folder",
  tags: "Tags",
  noTags: "No tags yet — type #tag in a note",
  folderDeleteConfirm: 'Delete folder "{name}"? Its notes will move to the root.',
  noNotes: "No notes yet — create one!",
  noNotesTrash: "Trash is empty",
  noSelection: "Select a note on the left, or create a new one",
  untitled: "Untitled",
  titlePlaceholder: "Note title",
  contentPlaceholder: "Start writing in Markdown… (CodeMirror 6 editor arrives in M1)",
  saving: "Saving…",
  saved: "Saved",
  saveError: "Save failed",
  conflict: "Version conflict — the server has a newer version",
  conflictReload: "Load server version",
  conflictKeepMine: "Keep my version",
  deleteNote: "Delete",
  deleteConfirm: "Move this note to trash?",
  restore: "Restore",
  deleteForever: "Delete forever",
  deleteForeverConfirm: "Permanently delete? This cannot be undone.",
  favorite: "Favorite",
  pin: "Pin to top",
  versionPrefix: "Version",
  updatedPrefix: "Updated",
  charCount: "{n} characters",
  loadError: "Could not load this note",
  focusMode: "Focus mode",
  typewriterMode: "Typewriter mode",
  graphView: "Knowledge graph",
  exportTitle: "Export",
  backupsTitle: "Backups",
  whatsNew: "What's new",
  search: "Search",
  back: "Back",
  tabMenu: "Folders",
  tabNotes: "Notes",
  tabEditor: "Editor",
  tabDrive: "Drive",
  attachFile: "Attach file",
  attachFailed: "Attachment upload failed",
  attachTooLarge: "Attachments are limited to 5 MB (use the Drive for larger files)",
  insertFromDrive: "Insert from Drive",
  drivePickerEmpty: "This folder is empty",
  drivePickerUp: "Up",
  drivePickerHint: "Pick a file to insert a link (images are embedded).",
  sectionNotes: "Notes",
  sectionDrive: "Drive",
  layoutEdit: "Edit only",
  layoutSplit: "Edit + preview",
  layoutPreview: "Preview only",
  outline: "Outline",
  share: "Share",
  versionHistory: "Version history",
  openSecondPane: "Open second pane (side by side)",
  closeSecondPane: "Close second pane",
} as const;

export type StringKey = keyof typeof en;

const zhTW: Record<StringKey, string> = {
  tagline: "執行於 Cloudflare Workers 上的私有 Markdown 筆記本與雲端硬碟",
  signIn: "登入",
  signingIn: "登入中…",
  username: "使用者名稱",
  password: "密碼",
  invalidCredentials: "使用者名稱或密碼錯誤",
  serverMisconfigured: "伺服器未設定登入帳密:請在 Worker 設定 ADMIN_USERNAME 與 ADMIN_PASSWORD 兩個 Secret(本地在 .dev.vars)",
  loginFailed: "登入失敗,請稍後重試",
  signOut: "登出",
  language: "語言",
  theme: "主題",
  light: "淺色",
  dark: "深色",
  system: "跟隨系統",
  accentColor: "強調色",
  settings: "設定",
  cancel: "取消",
  apply: "套用",
  folders: "資料夾",
  notesLabel: "筆記",
  showNoteList: "展開筆記列表",
  hideNoteList: "收合筆記列表",
  purge: "永久刪除",
  purgeConfirm: "永久刪除這篇筆記?此操作無法復原。",
  allNotes: "全部筆記",
  trash: "垃圾桶",
  newNote: "新增筆記",
  newFolder: "新增資料夾",
  folderNamePrompt: "資料夾名稱…",
  folderRenamePrompt: "重新命名資料夾",
  renameFolder: "重新命名",
  moveToFolder: "移到資料夾",
  noFolder: "未分類",
  tags: "標籤",
  noTags: "尚無標籤——在筆記中輸入 #標籤",
  folderDeleteConfirm: "刪除資料夾「{name}」?其中的筆記會移到根目錄。",
  noNotes: "尚無筆記——點「新增筆記」開始",
  noNotesTrash: "垃圾桶是空的",
  noSelection: "選擇一篇筆記,或新增一篇",
  untitled: "無標題",
  titlePlaceholder: "筆記標題",
  contentPlaceholder: "用 Markdown 開始寫作…",
  saving: "儲存中…",
  saved: "已儲存",
  saveError: "儲存失敗",
  conflict: "版本衝突——伺服器上有更新的版本",
  conflictReload: "載入伺服器版本",
  conflictKeepMine: "保留我的版本",
  deleteNote: "刪除",
  deleteConfirm: "把這篇筆記移到垃圾桶?",
  restore: "還原",
  deleteForever: "徹底刪除",
  deleteForeverConfirm: "徹底刪除後無法恢復,確定?",
  favorite: "收藏",
  pin: "置頂",
  versionPrefix: "版本",
  updatedPrefix: "更新於",
  charCount: "{n} 字元",
  loadError: "無法載入這篇筆記",
  focusMode: "專注模式",
  typewriterMode: "打字機模式",
  graphView: "知識圖譜",
  exportTitle: "匯出",
  backupsTitle: "備份",
  whatsNew: "更新公告",
  search: "搜尋",
  back: "返回",
  tabMenu: "分類",
  tabNotes: "筆記",
  tabEditor: "編輯",
  tabDrive: "雲端硬碟",
  attachFile: "附加檔案",
  attachFailed: "附件上傳失敗",
  attachTooLarge: "附件上限 5 MB(較大的檔案請放到雲端硬碟)",
  insertFromDrive: "從雲端硬碟插入",
  drivePickerEmpty: "此資料夾是空的",
  drivePickerUp: "上一層",
  drivePickerHint: "選擇檔案以插入連結(圖片會直接顯示)。",
  sectionNotes: "筆記",
  sectionDrive: "雲端硬碟",
  layoutEdit: "僅編輯",
  layoutSplit: "編輯 + 預覽",
  layoutPreview: "僅預覽",
  outline: "大綱",
  share: "分享",
  versionHistory: "版本歷史",
  openSecondPane: "開啟第二窗格(並排)",
  closeSecondPane: "關閉第二窗格",
};

const dictionaries: Record<Locale, Record<StringKey, string>> = { en, "zh-TW": zhTW };

const LOCALE_STORAGE_KEY = "roost.locale";

function detectLocale(): Locale {
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored === "zh-TW" || stored === "en") return stored;
  } catch {
    /* storage unavailable */
  }
  return typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh") ? "zh-TW" : "en";
}

export const locale = signal<Locale>(detectLocale());

export function setLocale(next: Locale): void {
  locale.value = next;
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    /* ignore */
  }
}

export function t(key: StringKey, vars?: Record<string, string | number>): string {
  let text = dictionaries[locale.value][key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

/** Human-friendly relative time, following the current locale. */
export function relTime(ts: number): string {
  const diff = Date.now() - ts;
  try {
    const rtf = new Intl.RelativeTimeFormat(locale.value, { numeric: "auto" });
    const minutes = Math.round(diff / 60_000);
    if (Math.abs(minutes) < 1) return rtf.format(-Math.round(diff / 1000), "second");
    if (Math.abs(minutes) < 60) return rtf.format(-minutes, "minute");
    const hours = Math.round(minutes / 60);
    if (Math.abs(hours) < 24) return rtf.format(-hours, "hour");
    const days = Math.round(hours / 24);
    if (Math.abs(days) < 30) return rtf.format(-days, "day");
  } catch {
    /* fall through to absolute date */
  }
  return new Date(ts).toLocaleDateString(locale.value);
}
