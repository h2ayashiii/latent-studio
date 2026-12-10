import { useMemo, useState } from "react";
import { KIND_LABELS } from "../defaults";
import type { GeneratedImage } from "../types";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  images: GeneratedImage[];
  onOpen: (image: GeneratedImage) => void;
  onUseParameters: (image: GeneratedImage) => void;
  onSendToImageToImage: (image: GeneratedImage) => void;
  onDelete: (image: GeneratedImage) => void;
}

/** All images generated in this session, newest first. Searches prompt text and seed. */
export function Gallery({ images, onOpen, onUseParameters, onSendToImageToImage, onDelete }: Props) {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return images;
    return images.filter(
      (i) =>
        i.params.prompt.toLowerCase().includes(q) ||
        i.params.negativePrompt.toLowerCase().includes(q) ||
        String(i.seed).includes(q),
    );
  }, [images, query]);

  return (
    <div className="gallery">
      <div className="search-box">
        <input placeholder="Search..." value={query} onChange={(e) => setQuery(e.target.value)} />
        <Icon name="search" size={14} />
      </div>
      <div className="gallery-list">
        {filtered.length === 0 && (
          <div className="empty-hint small">{images.length === 0 ? "No images yet" : "No matches"}</div>
        )}
        {filtered.map((image) => (
          <div key={image.id} className="gallery-item" title={image.params.prompt || "(empty prompt)"}>
            <img src={image.url} alt="" onClick={() => onOpen(image)} />
            <div className="gallery-item-meta">
              <span>{KIND_LABELS[image.kind]}</span>
              <span>{new Date(image.createdAt).toLocaleTimeString()}</span>
            </div>
            <div className="gallery-item-actions">
              <IconButton icon="restore" title="Use these parameters" size={14} onClick={() => onUseParameters(image)} />
              <IconButton
                icon="send"
                title="Send to Image to Image"
                size={14}
                onClick={() => onSendToImageToImage(image)}
              />
              <IconButton icon="trash" title="Delete" size={14} onClick={() => onDelete(image)} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
