import { useRef, useState } from "react";
import type { GenerationParams } from "../types";
import { IconButton, Menu } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  params: GenerationParams;
  onChange: (patch: Partial<GenerationParams>) => void;
}

const HELP_TEXT = [
  "Prompt syntax (planned):",
  "(word:1.2)  emphasis",
  "<lora:name:0.8>  LoRA",
  "embedding:name  textual inversion",
  "# comment  ignored line",
].join("\n");

export function PromptPanel({ params, onChange }: Props) {
  return (
    <div className="prompt-area">
      <PromptEditor
        title="Prompt"
        value={params.prompt}
        onChange={(prompt) => onChange({ prompt })}
        showTools
      />
      <PromptEditor
        title="Negative Prompt"
        value={params.negativePrompt}
        onChange={(negativePrompt) => onChange({ negativePrompt })}
      />
      <div className="section-header styles-row">
        <span>Styles</span>
        <div className="section-actions">
          <IconButton icon="pencil" title="Edit styles (planned)" disabled />
          <IconButton icon="plus" title="Add style (planned)" disabled />
        </div>
      </div>
    </div>
  );
}

function PromptEditor({
  title,
  value,
  onChange,
  showTools,
}: {
  title: string;
  value: string;
  onChange: (value: string) => void;
  showTools?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const gutter = useRef<HTMLDivElement>(null);
  const lineCount = Math.max(1, value.split("\n").length);

  return (
    <div className={`prompt-editor ${collapsed ? "collapsed" : ""}`}>
      <div className="prompt-editor-header">
        <button type="button" className="link-button" onClick={() => setCollapsed((v) => !v)}>
          {title}
          <Icon name={collapsed ? "chevronDown" : "chevronUp"} size={13} />
        </button>
        {showTools && (
          <div className="section-actions">
            <IconButton icon="help" title={HELP_TEXT} />
            <Menu
              align="right"
              trigger={(open) => <IconButton icon="more" title="More" onClick={open} />}
              items={[
                { label: "Clear", onSelect: () => onChange("") },
                {
                  label: "Copy",
                  onSelect: () => void navigator.clipboard?.writeText(value),
                },
              ]}
            />
          </div>
        )}
      </div>
      {!collapsed && (
        <div className="code-box">
          <div className="code-gutter" ref={gutter} aria-hidden="true">
            {Array.from({ length: lineCount }, (_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <textarea
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onScroll={(e) => {
              if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
            }}
          />
        </div>
      )}
    </div>
  );
}
