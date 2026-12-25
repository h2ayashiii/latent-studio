import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { getCompletions, getTagWordQuery, tagMatchesToCompletion, type CompletionContext, type CompletionSources } from "../lib/prompt/completion";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { highlightPrompt } from "../lib/prompt/highlight";
import { parsePrompt, resolveModelName } from "../lib/prompt/parse";
import { ensureTagsLoaded, loadTags, searchRemoteTags, useTagStatus } from "../lib/prompt/tags";
import { adjustEmphasisWeight } from "../lib/prompt/weight";
import { useStyleLibrary } from "../lib/styles";
import type { GenerationParams, PromptStyle } from "../types";
import { IconButton, Menu } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  params: GenerationParams;
  onChange: (patch: Partial<GenerationParams>) => void;
  /** LoRA files and embeddings from ComfyUI; null when not connected */
  sources: CompletionSources | null;
}

export function PromptPanel({ params, onChange, sources }: Props) {
  const tags = useTagStatus();
  const [wildcards, setWildcards] = useState<string[]>([]);
  // Wildcard files can change while the app runs; only their names are read, so ask again on each focus
  const refreshWildcards = useCallback(() => {
    if (!isTauri()) return;
    invoke<string[]>("wildcards_names").then(setWildcards, () => undefined);
  }, []);
  const completionSources = useMemo<CompletionSources>(
    () => ({
      loras: sources?.loras ?? [],
      embeddings: sources?.embeddings ?? [],
      wildcards,
    }),
    [sources, wildcards],
  );
  const onEditorFocus = useCallback(() => {
    ensureTagsLoaded();
    refreshWildcards();
  }, [refreshWildcards]);
  const tagsSummary = isTauri() ? tags.summary || (tags.loading ? "Tags: loading..." : "") : "";

  return (
    <div className="prompt-area">
      <PromptEditor
        title="Prompt"
        value={params.prompt}
        onChange={(prompt) => onChange({ prompt })}
        sources={sources}
        completion={completionSources}
        tagsLoaded={tags.loaded}
        tagsSummary={tagsSummary}
        onFocus={onEditorFocus}
      />
      <PromptEditor
        title="Negative Prompt"
        value={params.negativePrompt}
        onChange={(negativePrompt) => onChange({ negativePrompt })}
        sources={sources}
        completion={completionSources}
        tagsLoaded={tags.loaded}
        tagsSummary={tagsSummary}
        onFocus={onEditorFocus}
        isNegative
      />
      <StylesSection params={params} onChange={onChange} />
    </div>
  );
}

const STYLE_HELP = "{prompt} in a style is replaced by your prompt; without it the style is added after the prompt.";

/** Styles applied to this project, and the saved styles to pick from */
function StylesSection({ params, onChange }: Pick<Props, "params" | "onChange">) {
  const library = useStyleLibrary();
  const [editing, setEditing] = useState(false);
  const applied = params.styles ?? [];

  const setLibrary = (index: number, patch: Partial<PromptStyle>) =>
    library.save(library.styles.map((st, i) => (i === index ? { ...st, ...patch } : st)));

  return (
    <div className="styles-section">
      <div className="section-header styles-row">
        <span>Styles</span>
        <div className="section-actions">
          <IconButton icon="pencil" title="Edit saved styles" active={editing} onClick={() => setEditing((v) => !v)} />
          <Menu
            align="right"
            trigger={(open) => <IconButton icon="plus" title="Apply a style" onClick={open} />}
            items={[
              ...library.styles.map((st) => ({
                label: st.name || "(unnamed)",
                disabled: applied.some((a) => a.name === st.name),
                onSelect: () => onChange({ styles: [...applied, { ...st }] }),
              })),
              {
                label: "New style...",
                onSelect: () => {
                  library.save([...library.styles, { name: `Style ${library.styles.length + 1}`, prompt: "{prompt}", negativePrompt: "" }]);
                  setEditing(true);
                },
              },
            ]}
          />
        </div>
      </div>
      {applied.length > 0 && (
        <div className="style-chips">
          {applied.map((st, i) => (
            <span key={`${st.name}-${i}`} className="style-chip" title={[st.prompt, st.negativePrompt].filter(Boolean).join("\n---\n")}>
              {st.name || "(unnamed)"}
              <button type="button" title="Remove" onClick={() => onChange({ styles: applied.filter((_, j) => j !== i) })}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {editing && (
        <div className="style-editor">
          <div className="muted small">{STYLE_HELP} Saved on this PC; changes apply when a style is applied again.</div>
          {library.styles.length === 0 && <div className="muted small">No saved styles yet.</div>}
          {library.styles.map((st, i) => (
            <div key={i} className="style-edit-row">
              <div className="style-edit-head">
                <input
                  className="text-input"
                  value={st.name}
                  placeholder="Name"
                  onChange={(e) => setLibrary(i, { name: e.target.value })}
                />
                <IconButton
                  icon="trash"
                  title="Delete this saved style"
                  onClick={() => library.save(library.styles.filter((_, j) => j !== i))}
                />
              </div>
              <textarea
                className="text-input small-textarea"
                rows={2}
                value={st.prompt}
                placeholder="Prompt, e.g. {prompt}, cinematic lighting"
                spellCheck={false}
                onChange={(e) => setLibrary(i, { prompt: e.target.value })}
              />
              <textarea
                className="text-input small-textarea"
                rows={1}
                value={st.negativePrompt}
                placeholder="Negative prompt"
                spellCheck={false}
                onChange={(e) => setLibrary(i, { negativePrompt: e.target.value })}
              />
            </div>
          ))}
          <button
            type="button"
            className="secondary-button"
            onClick={() => library.save([...library.styles, { name: `Style ${library.styles.length + 1}`, prompt: "{prompt}", negativePrompt: "" }])}
          >
            Add style
          </button>
        </div>
      )}
    </div>
  );
}

const MIRROR_PROPS = [
  "font",
  "lineHeight",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "whiteSpace",
  "wordBreak",
  "overflowWrap",
  "letterSpacing",
  "tabSize",
] as const;

let caretMirror: {
  div: HTMLDivElement;
  text: Text;
  marker: HTMLSpanElement;
  source: WeakRef<HTMLTextAreaElement> | null;
  width: number;
  dpr: number;
} | null = null;

/**
 * Pixel position of a character in a wrapping textarea, measured with a reusable hidden copy
 * of the text that uses the same styles.
 */
function caretPosition(el: HTMLTextAreaElement, index: number): { x: number; y: number } {
  if (!caretMirror) {
    const div = document.createElement("div");
    Object.assign(div.style, {
      position: "fixed",
      visibility: "hidden",
      pointerEvents: "none",
      top: "0",
      left: "-9999px",
      boxSizing: "border-box",
    });
    const text = document.createTextNode("");
    const marker = document.createElement("span");
    marker.textContent = "\u200b";
    div.append(text, marker);
    document.body.appendChild(div);
    caretMirror = { div, text, marker, source: null, width: -1, dpr: -1 };
  }
  if (!caretMirror.div.isConnected) {
    document.body.appendChild(caretMirror.div);
  }
  const clientWidth = el.clientWidth;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio : 1;
  if (caretMirror.source?.deref() !== el || caretMirror.dpr !== dpr) {
    const style = getComputedStyle(el);
    for (const prop of MIRROR_PROPS) {
      caretMirror.div.style[prop] = style[prop];
    }
    caretMirror.source = new WeakRef(el);
    caretMirror.dpr = dpr;
    caretMirror.width = -1;
  }
  if (caretMirror.width !== clientWidth) {
    caretMirror.div.style.width = `${clientWidth}px`;
    caretMirror.width = clientWidth;
  }
  caretMirror.text.data = el.value.slice(0, index);
  return {
    x: caretMirror.marker.offsetLeft - el.scrollLeft,
    y: caretMirror.marker.offsetTop + caretMirror.marker.offsetHeight - el.scrollTop,
  };
}

/** Height of each logical line once wrapped, so the line numbers line up */
function useLineHeights(value: string, textarea: React.RefObject<HTMLTextAreaElement | null>, active: boolean) {
  const mirror = useRef<HTMLDivElement>(null);
  const [heights, setHeights] = useState<number[]>([]);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    if (!active) return;
    const el = textarea.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [textarea, active]);

  useLayoutEffect(() => {
    if (!active) return;
    const el = mirror.current;
    if (!el) return;
    const next = Array.from(el.children, (child) => (child as HTMLElement).offsetHeight);
    setHeights((prev) => (prev.length === next.length && prev.every((h, i) => h === next[i]) ? prev : next));
  }, [value, width, active]);

  if (!active) {
    return { heights, mirrorElement: null, lineCount: 0 };
  }
  const lines = value.split("\n");
  const mirrorElement = (
    <div className="code-mirror" ref={mirror} style={{ width }} aria-hidden="true">
      {lines.map((line, i) => (
        <div key={i}>{line || "\u200b"}</div>
      ))}
    </div>
  );
  return { heights, mirrorElement, lineCount: lines.length };
}

interface Suggestion extends CompletionContext {
  index: number;
  x: number;
  y: number;
}

function PromptEditor({
  title,
  value,
  onChange,
  sources,
  completion,
  tagsLoaded,
  tagsSummary,
  onFocus,
  isNegative,
}: {
  title: string;
  value: string;
  onChange: (value: string) => void;
  /** LoRAs and embeddings from ComfyUI, for checking the prompt */
  sources: CompletionSources | null;
  /** Everything the suggestions use (works without ComfyUI) */
  completion: CompletionSources;
  tagsLoaded: boolean;
  tagsSummary: string;
  onFocus: () => void;
  isNegative?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const highlight = useRef<HTMLDivElement>(null);
  const tokens = useMemo(() => highlightPrompt(value), [value]);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const { heights, mirrorElement, lineCount } = useLineHeights(value, textarea, !collapsed);
  const list = useRef<HTMLDivElement>(null);
  const blurTimer = useRef<number | null>(null);
  const searchTimer = useRef<number | null>(null);
  const searchGen = useRef(0);

  useEffect(() => {
    if (!collapsed) return;
    setSuggestion(null);
    if (searchTimer.current !== null) {
      clearTimeout(searchTimer.current);
      searchTimer.current = null;
    }
    searchGen.current += 1;
  }, [collapsed]);

  useEffect(() => () => {
    if (blurTimer.current !== null) clearTimeout(blurTimer.current);
    if (searchTimer.current !== null) clearTimeout(searchTimer.current);
  }, []);

  // Keep the highlighted suggestion visible when moving with the arrow keys
  const activeIndex = suggestion?.index;
  useEffect(() => {
    if (activeIndex !== undefined) (list.current?.children[activeIndex] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const applyContext = (el: HTMLTextAreaElement, context: CompletionContext | null) => {
    if (!context || context.items.length === 0) {
      setSuggestion(null);
      return;
    }
    const { x, y } = caretPosition(el, context.from);
    setSuggestion((s) => ({
      ...context,
      // Keep the highlighted row while typing when it is still in range
      index: s && s.from === context.from ? Math.min(s.index, context.items.length - 1) : 0,
      x: Math.max(0, Math.min(x, el.clientWidth - 260)),
      y,
    }));
  };

  const updateSuggestion = (text: string, caret: number) => {
    const gen = ++searchGen.current;
    if (searchTimer.current !== null) {
      clearTimeout(searchTimer.current);
      searchTimer.current = null;
    }
    const el = textarea.current;
    if (!el) {
      setSuggestion(null);
      return;
    }
    const context = getCompletions(text, caret, completion);
    if (context && context.items.length > 0) {
      applyContext(el, context);
      return;
    }
    const word = tagsLoaded && isTauri() ? getTagWordQuery(text, caret) : null;
    if (!word) {
      setSuggestion(null);
      return;
    }
    searchTimer.current = window.setTimeout(() => {
      searchTimer.current = null;
      void searchRemoteTags(word.query).then((matches) => {
        if (gen !== searchGen.current || textarea.current !== el) return;
        applyContext(el, tagMatchesToCompletion(matches, word.from, word.to));
      }).catch(() => {
        if (gen === searchGen.current) setSuggestion(null);
      });
    }, 50);
  };

  const accept = (s: Suggestion, index = s.index) => {
    const item = s.items[index];
    const next = value.slice(0, s.from) + item.insert + value.slice(s.to);
    onChange(next);
    setSuggestion(null);
    const caret = s.from + item.insert.length;
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(caret, caret);
      // `<lora:` goes straight on to the list of names
      if (/^<[a-z]+:$/.test(item.insert)) updateSuggestion(next, caret);
    });
  };

  const insertAtCaret = (snippet: string) => {
    const el = textarea.current;
    const caret = el?.selectionStart ?? value.length;
    const next = value.slice(0, caret) + snippet + value.slice(el?.selectionEnd ?? caret);
    onChange(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret + snippet.length, caret + snippet.length);
      updateSuggestion(next, caret + snippet.length);
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      const el = e.currentTarget;
      if (el.selectionStart === el.selectionEnd) {
        const result = adjustEmphasisWeight(value, el.selectionStart, e.key === "ArrowUp" ? 1 : -1);
        if (result) {
          e.preventDefault();
          if (result.text !== value) onChange(result.text);
          requestAnimationFrame(() => {
            el.setSelectionRange(result.cursor, result.cursor);
          });
        }
      }
      return;
    }
    if (!suggestion || e.ctrlKey || e.metaKey || e.altKey) return;
    const count = suggestion.items.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const delta = e.key === "ArrowDown" ? 1 : -1;
      setSuggestion({ ...suggestion, index: (suggestion.index + delta + count) % count });
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      accept(suggestion);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setSuggestion(null);
    }
  };

  return (
    <div className={`prompt-editor ${collapsed ? "collapsed" : ""}`}>
      <div className="prompt-editor-header">
        <button type="button" className="link-button" onClick={() => setCollapsed((v) => !v)}>
          {title}
          <Icon name={collapsed ? "chevronDown" : "chevronUp"} size={13} />
        </button>
        <div className="section-actions">
          <Menu
            align="right"
            trigger={(open) => <IconButton icon="more" title="More" onClick={open} />}
            items={[
              { label: "Insert LoRA", onSelect: () => insertAtCaret("<lora:"), disabled: isNegative },
              { label: "Insert embedding", onSelect: () => insertAtCaret("<embedding:") },
              { label: "Insert wildcard", onSelect: () => insertAtCaret("<wildcard:") },
              ...(isTauri()
                ? [
                    { label: "Open wildcards folder", onSelect: () => void invoke("wildcards_open_folder").catch(() => undefined) },
                    { label: "Open tags folder", onSelect: () => void invoke("tags_open_folder").catch(() => undefined) },
                    { label: "Reload tags", onSelect: () => void loadTags() },
                    ...(tagsSummary ? [{ label: tagsSummary, onSelect: () => undefined, disabled: true }] : []),
                  ]
                : []),
              { label: "Copy", onSelect: () => void navigator.clipboard?.writeText(value).catch(() => undefined) },
              { label: "Clear", onSelect: () => onChange("") },
            ]}
          />
        </div>
      </div>
      {!collapsed && (
        <>
          <div className="code-box">
            <div className="code-gutter" ref={gutter} aria-hidden="true">
              {Array.from({ length: lineCount }, (_, i) => (
                <div key={i} style={heights[i] ? { height: heights[i] } : undefined}>
                  {i + 1}
                </div>
              ))}
            </div>
            <div className="code-input">
            <div className="code-highlight" ref={highlight} aria-hidden="true">
              {tokens.map((t, i) =>
                t.kind === "text" ? t.text : (
                  <span key={i} className={`tok-${t.kind}`}>
                    {t.text}
                  </span>
                ),
              )}
              {"\u200b"}
            </div>
            <textarea
              ref={textarea}
              spellCheck={false}
              value={value}
              onChange={(e) => {
                onChange(e.target.value);
                // While an IME is converting (Japanese), the text is not final yet
                if ((e.nativeEvent as InputEvent).isComposing) setSuggestion(null);
                else updateSuggestion(e.target.value, e.target.selectionStart);
              }}
              onFocus={() => {
                if (blurTimer.current !== null) {
                  clearTimeout(blurTimer.current);
                  blurTimer.current = null;
                }
                onFocus();
              }}
              onCompositionEnd={(e) => updateSuggestion(e.currentTarget.value, e.currentTarget.selectionStart)}
              onKeyDown={onKeyDown}
              onClick={(e) => updateSuggestion(value, e.currentTarget.selectionStart)}
              onBlur={() => {
                if (blurTimer.current !== null) clearTimeout(blurTimer.current);
                blurTimer.current = window.setTimeout(() => {
                  blurTimer.current = null;
                  setSuggestion(null);
                }, 150);
              }}
              onScroll={(e) => {
                if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
                if (highlight.current) highlight.current.scrollTop = e.currentTarget.scrollTop;
                setSuggestion(null);
              }}
            />
            </div>
            {mirrorElement}
            {suggestion && (
              <div className="completion-list" ref={list} style={{ left: 34 + suggestion.x, top: suggestion.y }} role="listbox">
                {suggestion.items.map((item, i) => (
                  <div
                    key={`${item.insert}-${i}`}
                    role="option"
                    aria-selected={i === suggestion.index}
                    className={`completion-item ${i === suggestion.index ? "active" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      accept(suggestion, i);
                    }}
                  >
                    <span>{item.label}</span>
                    {item.detail && <span className="completion-detail">{item.detail}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
          <PromptSummary value={value} sources={sources} isNegative={isNegative} />
        </>
      )}
    </div>
  );
}

/** LoRAs found in the text and problems with the syntax */
function PromptSummary({
  value,
  sources,
  isNegative,
}: {
  value: string;
  sources: CompletionSources | null;
  isNegative?: boolean;
}) {
  const parsed = useMemo(() => parsePrompt(value), [value]);
  if (parsed.loras.length === 0 && parsed.issues.length === 0) return null;

  return (
    <div className="prompt-summary">
      {parsed.loras.map((lora, i) => {
        const resolved = sources ? resolveModelName(lora.name, sources.loras) : null;
        const error = isNegative
          ? "Ignored in the negative prompt"
          : resolved && "error" in resolved
            ? resolved.error
            : null;
        const weights =
          lora.modelStrength === lora.clipStrength
            ? `${lora.modelStrength}`
            : `${lora.modelStrength} / ${lora.clipStrength}`;
        return (
          <span
            key={`${lora.name}-${i}`}
            className={`lora-chip ${error ? "invalid" : ""}`}
            title={error ?? (resolved && "file" in resolved ? resolved.file : "Not checked (not connected)")}
          >
            LoRA {lora.name} <b>{weights}</b>
          </span>
        );
      })}
      {parsed.issues.map((issue, i) => (
        <span key={i} className={`prompt-issue ${issue.severity}`}>
          {issue.message}
        </span>
      ))}
    </div>
  );
}
