import { useRef, useState } from "react";
import type { GenerationParams } from "../types";
import { Card, IconButton } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  params: GenerationParams;
  onChange: (patch: Partial<GenerationParams>) => void;
}

function loadImage(file: File): Promise<GenerationParams["inputImage"]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const url = String(reader.result);
      const img = new Image();
      img.onload = () => resolve({ name: file.name, url, width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error("Not an image"));
      img.src = url;
    };
    reader.readAsDataURL(file);
  });
}

/** Source image for image to image */
export function InputImageCard({ params, onChange }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const image = params.inputImage;

  const accept = async (file: File | undefined) => {
    if (!file || !file.type.startsWith("image/")) return;
    onChange({ inputImage: await loadImage(file) });
  };

  return (
    <Card>
      <div className="section-header">
        <span>Input Image</span>
        <div className="section-actions">
          <IconButton
            icon="restore"
            title="Use the input image size"
            disabled={!image}
            onClick={() => image && onChange({ width: image.width, height: image.height })}
          />
          <IconButton icon="trash" title="Clear" disabled={!image} onClick={() => onChange({ inputImage: null })} />
        </div>
      </div>
      <div
        className={`drop-zone ${dragOver ? "drag-over" : ""}`}
        onClick={() => fileInput.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void accept(e.dataTransfer.files[0]);
        }}
      >
        {image ? (
          <>
            <img src={image.url} alt={image.name} />
            <span className="drop-zone-caption">
              {image.name} · {image.width}×{image.height}
            </span>
          </>
        ) : (
          <span className="drop-zone-empty">
            <Icon name="upload" size={22} />
            Drop an image or click to select
          </span>
        )}
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          void accept(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </Card>
  );
}
