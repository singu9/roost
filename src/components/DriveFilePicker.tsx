import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import type { DriveItem } from "../api";
import { t } from "../i18n";
import { Icon } from "./Icon";
import { hydrateThumbs, mediaKind, peekThumb, thumbKind } from "../drive/thumbs";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Called with the chosen Drive file. */
  onPick: (item: DriveItem) => void;
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Small folder browser over /api/drive/list for "Insert from Drive". */
export function DriveFilePicker(props: Props) {
  const [path, setPath] = useState("/");
  const [items, setItems] = useState<DriveItem[] | null>(null);
  const [error, setError] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  // Images and videos get real thumbnails (lazy, cached in memory; see ../drive/thumbs.ts).
  useEffect(() => {
    if (!items || !listRef.current) return;
    return hydrateThumbs(listRef.current, (p) => items.find((i) => i.path === p));
  }, [items]);

  useEffect(() => {
    if (!props.open) return;
    let cancelled = false;
    setItems(null);
    setError("");
    api
      .driveList(path)
      .then((r) => !cancelled && setItems(r.items))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [props.open, path]);

  if (!props.open) return null;
  const segs = path.split("/").filter(Boolean);
  const up = segs.length ? "/" + segs.slice(0, -1).join("/") : null;

  return (
    <div class="modal-overlay" onClick={props.onClose}>
      <div class="modal-content drive-picker" onClick={(e) => e.stopPropagation()}>
        <div class="modal-header">
          <h2>{t("insertFromDrive")}</h2>
          <button class="btn ghost small" aria-label={t("cancel")} onClick={props.onClose}>
            ✕
          </button>
        </div>
        <div class="drive-picker-crumbs">
          <button class="btn ghost small" disabled={up === null} onClick={() => up !== null && setPath(up || "/")} title={t("drivePickerUp")}>
            <Icon name="back" size={16} />
          </button>
          <button class="crumb" data-crumb="/" onClick={() => setPath("/")}>
            <Icon name="drive" size={15} />
          </button>
          {segs.map((s, i) => (
            <span key={i}>
              <span class="crumb-sep">/</span>
              <button class="crumb" data-crumb={"/" + segs.slice(0, i + 1).join("/")} onClick={() => setPath("/" + segs.slice(0, i + 1).join("/"))}>
                {s}
              </button>
            </span>
          ))}
        </div>
        <div class="drive-picker-list" ref={listRef}>
          {error && <div class="error-box">{error}</div>}
          {!error && items === null && <div class="drive-picker-empty">…</div>}
          {items && items.length === 0 && <div class="drive-picker-empty">{t("drivePickerEmpty")}</div>}
          {items?.map((it) => (
            <button
              key={it.path}
              class={`drive-picker-row ${it.type}`}
              data-path={it.path}
              onClick={() => (it.type === "folder" ? setPath(it.path) : props.onPick(it))}
            >
              <RowIcon item={it} />
              <span class="name">{it.name}</span>
              {it.type === "file" && <span class="size">{fmtSize(it.size)}</span>}
            </button>
          ))}
        </div>
        <div class="drive-picker-hint">{t("drivePickerHint")}</div>
      </div>
    </div>
  );
}

/** Folder / file icon, or a thumbnail holder for images and videos (the icon stays as the fallback). */
function RowIcon({ item }: { item: DriveItem }) {
  if (item.type === "folder") return <Icon name="folder" size={16} />;
  const tk = thumbKind(item);
  const kind = mediaKind(item);
  if (!tk) return <span class={`drive-picker-icon kind-${kind || "file"}`}><Icon name="notes" size={16} /></span>;
  const cached = peekThumb(item);
  return (
    <span
      class={`drive-picker-thumb ${tk === "video" ? "is-video" : ""} ${cached ? "has-thumb" : ""}`}
      data-thumb-path={item.path}
      data-thumb-done={cached !== undefined ? "1" : undefined}
    >
      <Icon name="notes" size={16} />
      {cached && <img class="thumb-img" alt="" src={cached} draggable={false} />}
    </span>
  );
}
