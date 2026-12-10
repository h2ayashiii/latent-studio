import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

/**
 * How requests reach ComfyUI.
 *
 * In the Tauri app they go through the Rust side (no Origin header, so ComfyUI's
 * same-origin check passes without enabling CORS). In a plain browser or in Node
 * (tests), fetch and WebSocket are used directly.
 */

export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  contentType?: string;
  body?: Uint8Array;
}

export interface HttpResponse {
  status: number;
  contentType: string;
  body: Uint8Array;
}

export interface SocketHandlers {
  onText: (data: string) => void;
  onBinary: (data: Uint8Array) => void;
  onClose: (reason: string | null) => void;
}

export interface SocketHandle {
  close: () => void;
}

export interface Transport {
  request(request: HttpRequest): Promise<HttpResponse>;
  /** Resolves once the socket is open */
  openSocket(url: string, handlers: SocketHandlers): Promise<SocketHandle>;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export const directTransport: Transport = {
  async request({ method, url, contentType, body }) {
    const response = await fetch(url, {
      method,
      headers: contentType ? { "Content-Type": contentType } : undefined,
      body: body as BodyInit | undefined,
    });
    return {
      status: response.status,
      contentType: response.headers.get("content-type") ?? "",
      body: new Uint8Array(await response.arrayBuffer()),
    };
  },

  openSocket(url, handlers) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
      let opened = false;
      socket.onopen = () => {
        opened = true;
        resolve({ close: () => socket.close() });
      };
      socket.onerror = () => {
        if (!opened) reject(new Error(`WebSocket connection failed: ${url}`));
      };
      socket.onmessage = (event) => {
        if (typeof event.data === "string") handlers.onText(event.data);
        else handlers.onBinary(new Uint8Array(event.data as ArrayBuffer));
      };
      socket.onclose = (event) => {
        if (opened) handlers.onClose(event.reason || null);
      };
    });
  },
};

type WsEvent =
  | { kind: "text"; data: string }
  | { kind: "binary"; dataBase64: string }
  | { kind: "closed"; reason: string | null };

export const tauriTransport: Transport = {
  async request({ method, url, contentType, body }) {
    const response = await invoke<{ status: number; contentType: string; bodyBase64: string }>("comfy_http", {
      request: { method, url, contentType, bodyBase64: body ? bytesToBase64(body) : undefined },
    });
    return {
      status: response.status,
      contentType: response.contentType,
      body: base64ToBytes(response.bodyBase64),
    };
  },

  async openSocket(url, handlers) {
    const channel = new Channel<WsEvent>();
    channel.onmessage = (event) => {
      if (event.kind === "text") handlers.onText(event.data);
      else if (event.kind === "binary") handlers.onBinary(base64ToBytes(event.dataBase64));
      else handlers.onClose(event.reason);
    };
    const id = await invoke<number>("comfy_ws_open", { url, onEvent: channel });
    return { close: () => void invoke("comfy_ws_close", { id }) };
  },
};

export function defaultTransport(): Transport {
  return isTauri() ? tauriTransport : directTransport;
}
