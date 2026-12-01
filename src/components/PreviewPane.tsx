import { useEffect, useMemo, useRef } from "preact/hooks";
import { renderMarkdown } from "../markdown";

interface Props {
  source: string;
  onScroll?: (ratio: number) => void;
}

// ---- Mermaid hydration --------------------------------------------------------------------
// markdown.ts emits ```mermaid fences as <div class="mermaid-block" data-mermaid="…"> with the escaped
// source; here the client turns them into diagrams. Mermaid is large, so it is loaded lazily the first
// time a note actually contains a diagram. Rendered SVGs are cached per (theme, source) so typing
// elsewhere in the note does not make diagrams flicker.
const svgCache = new Map<string, string>();
let mermaidPromise: Promise<typeof import("mermaid").default> | null = null;
let mermaidTheme = "";
let seq = 0;

function currentTheme(): "dark" | "default" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "default";
}

async function loadMermaid() {
  mermaidPromise ??= import("mermaid").then((m) => m.default);
  const mermaid = await mermaidPromise;
  const themeName = currentTheme();
  if (mermaidTheme !== themeName) {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: themeName });
    mermaidTheme = themeName;
  }
  return mermaid;
}

async function hydrateMermaid(root: HTMLElement): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block[data-mermaid]"));
  if (!blocks.length) return;
  const themeName = currentTheme();
  const pending = blocks.filter((el) => {
    const cached = svgCache.get(`${themeName}\n${el.dataset.mermaid ?? ""}`);
    if (cached) el.innerHTML = cached;
    return !cached;
  });
  if (!pending.length) return;
  let mermaid: Awaited<ReturnType<typeof loadMermaid>>;
  try {
    mermaid = await loadMermaid();
  } catch (err) {
    console.warn("[mermaid] failed to load", err);
    return;
  }
  for (const el of pending) {
    const src = el.dataset.mermaid ?? "";
    if (!el.isConnected) continue;
    try {
      const { svg } = await mermaid.render(`roost-mermaid-${++seq}`, src);
      svgCache.set(`${themeName}\n${src}`, svg);
      if (svgCache.size > 100) svgCache.delete(svgCache.keys().next().value as string);
      if (el.isConnected) el.innerHTML = svg;
    } catch {
      el.classList.add("mermaid-error"); // keep showing the escaped source
    }
  }
}

export function PreviewPane(props: Props) {
  const html = useMemo(() => renderMarkdown(props.source), [props.source]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) void hydrateMermaid(ref.current);
  }, [html]);
  return (
    <div
      ref={ref}
      class="preview-pane"
      onScroll={(e) => {
        const el = e.currentTarget as HTMLDivElement;
        const max = el.scrollHeight - el.clientHeight;
        if (max > 0) props.onScroll?.(el.scrollTop / max);
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
