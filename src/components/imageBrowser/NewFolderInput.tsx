import { useState } from "react";

/** A new folder's name: typed in place, created on Enter */
export function NewFolderInput({ onCreate, onCancel }: { onCreate: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  return (
    <input
      className="text-input new-folder-input"
      autoFocus
      value={name}
      placeholder="Folder name (a/b for a subfolder)"
      spellCheck={false}
      onChange={(e) => setName(e.target.value)}
      onBlur={onCancel}
      onKeyDown={(e) => {
        if (e.key === "Enter" && name.trim()) onCreate(name.trim());
        if (e.key === "Escape") onCancel();
      }}
    />
  );
}
