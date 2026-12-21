import { ComfyClient, type ComfyPrompt, type ImageRef } from "./client";
import type { SocketHandle } from "./transport";

export interface ProgressEvent {
  promptId: string;
  nodeId: string;
  value: number;
  max: number;
}

export interface PreviewImage {
  data: Uint8Array;
  mimeType: string;
}

export interface ExecuteOptions {
  /** Node whose `executed` output holds the result images (the SaveImage node) */
  outputNodeId: string;
  signal?: AbortSignal;
  onNodeStart?: (nodeId: string) => void;
  onProgress?: (event: ProgressEvent) => void;
  onPreview?: (image: PreviewImage) => void;
  /** Written into the saved PNG files as text chunks */
  extraPngInfo?: Record<string, unknown>;
}

export class GenerationCancelledError extends Error {
  constructor() {
    super("Generation was cancelled");
    this.name = "GenerationCancelledError";
  }
}

export class ExecutionError extends Error {
  constructor(
    message: string,
    readonly nodeId: string | null,
    readonly nodeType: string | null,
  ) {
    super(message);
    this.name = "ExecutionError";
  }
}

interface SocketMessage {
  type: string;
  data: Record<string, unknown> & { prompt_id?: string };
}

type PromptListener = (message: SocketMessage) => void;

/** Binary preview frames: 4-byte event type, then the payload (see ComfyUI server.py) */
const PREVIEW_IMAGE = 1;
const PREVIEW_IMAGE_WITH_METADATA = 4;

export function parsePreviewFrame(frame: Uint8Array): PreviewImage | null {
  if (frame.length < 8) return null;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const event = view.getUint32(0);
  if (event === PREVIEW_IMAGE) {
    const format = view.getUint32(4);
    return { data: frame.slice(8), mimeType: format === 2 ? "image/png" : "image/jpeg" };
  }
  if (event === PREVIEW_IMAGE_WITH_METADATA) {
    const metadataLength = view.getUint32(4);
    const metadataEnd = 8 + metadataLength;
    if (frame.length < metadataEnd) return null;
    let mimeType = "image/jpeg";
    try {
      const metadata = JSON.parse(new TextDecoder().decode(frame.slice(8, metadataEnd))) as { image_type?: string };
      mimeType = metadata.image_type ?? mimeType;
    } catch {
      // keep the default
    }
    return { data: frame.slice(metadataEnd), mimeType };
  }
  return null;
}

/**
 * A WebSocket session with ComfyUI. Routes messages to the prompt they belong to,
 * and runs prompts to completion with `execute`.
 */
export class ComfyConnection {
  private socket: SocketHandle | null = null;
  private listeners = new Map<string, PromptListener>();
  /** Messages for prompts with no listener yet (they can arrive before /prompt answers) */
  private unclaimed = new Map<string, SocketMessage[]>();
  /** Previews carry no prompt id: they belong to the prompt that is executing */
  private executingPromptId: string | null = null;
  private previewListeners = new Map<string, (image: PreviewImage) => void>();

  onClose: ((reason: string | null) => void) | null = null;

  constructor(readonly client: ComfyClient) {}

  get isConnected(): boolean {
    return this.socket !== null;
  }

  async connect(): Promise<void> {
    if (this.socket) return;
    this.socket = await this.client.transport.openSocket(this.client.socketUrl, {
      onText: (text) => this.handleText(text),
      onBinary: (frame) => this.handleBinary(frame),
      onClose: (reason) => {
        this.socket = null;
        for (const listener of this.listeners.values()) {
          listener({ type: "socket_closed", data: { reason: reason ?? "connection closed" } });
        }
        this.onClose?.(reason);
      },
    });
  }

  close(): void {
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private handleText(text: string) {
    let message: SocketMessage;
    try {
      message = JSON.parse(text) as SocketMessage;
    } catch {
      return;
    }
    const promptId = message.data?.prompt_id;
    if (!promptId) return;
    if (message.type === "execution_start" || (message.type === "executing" && message.data.node)) {
      this.executingPromptId = promptId;
    }
    const listener = this.listeners.get(promptId);
    if (listener) {
      listener(message);
    } else {
      const list = this.unclaimed.get(promptId) ?? [];
      list.push(message);
      this.unclaimed.set(promptId, list);
      // Keep the buffer from growing with other clients' prompts
      if (this.unclaimed.size > 32) this.unclaimed.delete(this.unclaimed.keys().next().value!);
    }
  }

  private handleBinary(frame: Uint8Array) {
    const preview = parsePreviewFrame(frame);
    if (preview && this.executingPromptId) this.previewListeners.get(this.executingPromptId)?.(preview);
  }

  private listen(promptId: string, listener: PromptListener, onPreview?: (image: PreviewImage) => void) {
    this.listeners.set(promptId, listener);
    if (onPreview) this.previewListeners.set(promptId, onPreview);
    const buffered = this.unclaimed.get(promptId);
    this.unclaimed.delete(promptId);
    buffered?.forEach(listener);
  }

  private unlisten(promptId: string) {
    this.listeners.delete(promptId);
    this.previewListeners.delete(promptId);
  }

  /** Queues the graph and resolves with the output images once ComfyUI has run it. */
  async execute(prompt: ComfyPrompt, options: ExecuteOptions): Promise<ImageRef[]> {
    await this.connect();
    if (options.signal?.aborted) throw new GenerationCancelledError();

    const requestedId: string = crypto.randomUUID();
    const images: ImageRef[] = [];
    let settle: { resolve: () => void; reject: (e: Error) => void } | null = null;
    const finished = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
    // Prevent unhandled rejection if WS closes while queuePrompt() is still awaiting and also rejects
    finished.catch(() => {});

    const listener: PromptListener = ({ type, data }) => {
      switch (type) {
        case "executing":
          if (data.node === null) settle!.resolve();
          else options.onNodeStart?.(String(data.node));
          break;
        case "progress":
          options.onProgress?.({
            promptId: String(data.prompt_id),
            nodeId: String(data.node),
            value: Number(data.value),
            max: Number(data.max),
          });
          break;
        case "executed":
          if (String(data.node) === options.outputNodeId) {
            const output = data.output as { images?: ImageRef[] } | undefined;
            images.push(...(output?.images ?? []));
          }
          break;
        case "execution_success":
          settle!.resolve();
          break;
        case "execution_interrupted":
          settle!.reject(new GenerationCancelledError());
          break;
        case "execution_error":
          settle!.reject(
            new ExecutionError(
              `${String(data.node_type ?? "Node")}: ${String(data.exception_message ?? "execution failed").trim()}`,
              data.node_id != null ? String(data.node_id) : null,
              data.node_type != null ? String(data.node_type) : null,
            ),
          );
          break;
        case "socket_closed":
          settle!.reject(new Error(`Lost the connection to ComfyUI: ${String(data.reason)}`));
          break;
      }
    };

    this.listen(requestedId, listener, options.onPreview);
    let promptId = requestedId;
    const onAbort = () => {
      void this.client.interrupt(promptId).catch(() => undefined);
      void this.client.deleteFromQueue(promptId).catch(() => undefined);
      settle!.reject(new GenerationCancelledError());
    };

    try {
      promptId = await this.client.queuePrompt(prompt, requestedId, options.extraPngInfo);
      if (promptId !== requestedId) {
        // Older ComfyUI versions ignore the requested id
        this.unlisten(requestedId);
        this.listen(promptId, listener, options.onPreview);
      }
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) onAbort();
      await finished;
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      this.unlisten(promptId);
      this.unlisten(requestedId);
    }

    if (images.length === 0) {
      // Outputs of cached nodes are not always sent over the socket
      images.push(...((await this.client.historyImages(promptId))[options.outputNodeId] ?? []));
    }
    return images;
  }
}
