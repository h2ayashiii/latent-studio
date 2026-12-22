import { useEffect, useRef, useState } from "react";

/** A folder's name: typed in place, submitted on Enter (used for new folders and inline rename) */
export function NewFolderInput({
  initialValue = "",
  placeholder = "Folder name (a/b for a subfolder)",
  style,
  onCreate,
  onCancel,
}: {
  initialValue?: string;
  placeholder?: string;
  style?: React.CSSProperties;
  onCreate: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const committed = useRef(false);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const commit = () => {
    if (committed.current) return;
    committed.current = true;
    const trimmed = name.trim();
    if (trimmed) onCreate(trimmed);
    else onCancel();
  };

  return (
    <input
      ref={inputRef}
      className="text-input new-folder-input"
      style={style}
      autoFocus
      value={name}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => {
        if (!committed.current) onCancel();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          commit();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          committed.current = true;
          onCancel();
        }
      }}
    />
  );
}
