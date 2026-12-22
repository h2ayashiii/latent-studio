import { useRef, useState } from "react";
import type { GenerationParams, InputImage } from "../types";
import { Card, IconButton } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  params: GenerationParams;
  onChange: (patch: Partial<GenerationParams>) => void;
}

function loadImage(file: File): Promise<InputImage> {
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

/** An image chosen by drop or file dialog */
export function ImageDrop({
  image,
  onChange,
  compact,
}: {
  image: InputImage | null;
  onChange: (image: InputImage | null) => void;
  compact?: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const accept = async (file: File | undefined) => {
    if (!file || !file.type.startsWith("image/")) return;
    setLoadError(null);
    try {
      onChange(await loadImage(file));
    } catch {
      setLoadError("Could not read this image file.");
    }
  };

  return (
    <>
      <div
        className={`drop-zone ${dragOver ? "drag-over" : ""} ${compact ? "compact" : ""}`}
        onClick={() => fileInput.current?.click()}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          // Here the image is the input image, not a source of parameters for the whole project
          e.preventDefault();
          e.stopPropagation();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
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
      {loadError && <div className="name-hint small error-text">{loadError}</div>}
    </>
  );
}

/** Source image for image to image */
export function InputImageCard({ params, onChange }: Props) {
  const image = params.inputImage;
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
      <ImageDrop image={image} onChange={(inputImage) => onChange({ inputImage })} />
    </Card>
  );
}
