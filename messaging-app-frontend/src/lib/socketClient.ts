import {
  W3_MAGIC,
  W3_PACKET_EVENT,
  decodeW3Packet,
  encodeW3Event,
  isW3EventName,
} from "./socketBinaryParser";

type Listener = (...args: unknown[]) => void;

export type SocketOptions = {
  withCredentials?: boolean;
  transports?: string[];
  auth?: Record<string, unknown>;
  query?: Record<string, string | number | boolean>;
  reconnection?: boolean;
  reconnectionAttempts?: number;
  autoConnect?: boolean;
};

class Emitter {
  private map = new Map<string, Set<Listener>>();

  on<T extends unknown[]>(event: string, fn: (...args: T) => void): this {
    let set = this.map.get(event);
    if (!set) {
      set = new Set();
      this.map.set(event, set);
    }
    set.add(fn as Listener);
    return this;
  }

  off<T extends unknown[]>(event: string, fn?: (...args: T) => void): this {
    if (!fn) {
      this.map.delete(event);
    } else {
      this.map.get(event)?.delete(fn as Listener);
    }
    return this;
  }

  protected emitLocal(event: string, ...args: unknown[]) {
    const set = this.map.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      fn(...args);
    }
  }
}

function buildWsUrl(
  baseUrl: string,
  query?: Record<string, string | number | boolean>,
): string {
  const url = new URL(baseUrl, typeof window !== "undefined" ? window.location.origin : "http://localhost");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/socket.io/";
  url.searchParams.set("EIO", "4");
  url.searchParams.set("transport", "websocket");
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function splitPacketIdAndJson(payload: string): [number | null, string] {
  let i = 0;
  while (i < payload.length && payload.charCodeAt(i) >= 48 && payload.charCodeAt(i) <= 57) {
    i++;
  }
  if (i === 0) return [null, payload];
  return [Number(payload.slice(0, i)), payload.slice(i)];
}

export class Socket extends Emitter {
  connected = false;
  readonly io = new Emitter();

  private ws: WebSocket | null = null;
  private ackId = 0;
  private acks = new Map<number, (...args: unknown[]) => void>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimeoutMs = 65_000;
  private attempts = 0;
  private closedManually = false;

  constructor(
    private readonly url: string,
    private readonly opts: SocketOptions = {},
  ) {
    super();
    if (opts.autoConnect !== false) {
      this.connect();
    }
  }

  override on(event: "connect_error", fn: (err: Error) => void): this;
  override on<T extends unknown[]>(event: string, fn: (...args: T) => void): this;
  override on(event: string, fn: (...args: never[]) => void): this {
    return super.on(event, fn as (...args: unknown[]) => void);
  }

  connect(): this {
    this.closedManually = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return this;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(buildWsUrl(this.url, this.opts.query));
    } catch (err) {
      this.emitLocal("connect_error", err instanceof Error ? err : new Error("WebSocket failed"));
      this.scheduleReconnect();
      return this;
    }

    this.ws = ws;
    ws.binaryType = "arraybuffer";

    ws.onopen = () => {
      this.resetPingWatchdog();
    };

    ws.onmessage = (event) => {
      if (typeof event.data === "string") {
        this.handleEnginePacket(ws, event.data);
        return;
      }
      const bytes =
        event.data instanceof Uint8Array
          ? event.data
          : event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : ArrayBuffer.isView(event.data)
              ? new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength)
              : null;
      if (bytes && bytes.length >= 2 && bytes[0] === W3_MAGIC) {
        this.resetPingWatchdog();
        try {
          const decoded = decodeW3Packet(bytes);
          if (decoded.type === W3_PACKET_EVENT) {
            this.emitLocal(decoded.data[0], decoded.data[1]);
          } else {
            const cb = this.acks.get(decoded.id);
            if (cb) {
              this.acks.delete(decoded.id);
              cb(...decoded.data);
            }
          }
        } catch {
          // ignore malformed binary packet
        }
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      if (!this.connected) {
        this.emitLocal("connect_error", new Error("WebSocket connection error"));
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearPingWatchdog();
      const wasConnected = this.connected;
      this.connected = false;
      this.acks.clear();
      if (wasConnected) {
        this.emitLocal("disconnect", "transport close");
      }
      if (!this.closedManually) {
        this.scheduleReconnect();
      }
    };

    return this;
  }

  disconnect(): this {
    this.closedManually = true;
    this.clearReconnect();
    this.clearPingWatchdog();
    this.acks.clear();
    const ws = this.ws;
    this.ws = null;
    const wasConnected = this.connected;
    this.connected = false;
    if (ws) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send("41");
        } catch {
          // ignore close send failure
        }
      }
      ws.close();
    }
    if (wasConnected) {
      this.emitLocal("disconnect", "io client disconnect");
    }
    return this;
  }

  emit(event: string, ...args: unknown[]): this {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.connected) {
      return this;
    }
    const last = args[args.length - 1];
    const hasAck = typeof last === "function";
    const useBinary =
      (this.opts.auth?.w === 3 ||
        this.opts.auth?.w === "3" ||
        this.opts.query?.w === "3") &&
      isW3EventName(event);

    if (useBinary) {
      const id = hasAck ? this.ackId++ : undefined;
      if (hasAck && id !== undefined) {
        this.acks.set(id, last as (...a: unknown[]) => void);
      }
      const encoded = encodeW3Event(event, args[0], id);
      if (encoded) {
        this.ws.send(encoded);
        return this;
      }
      if (id !== undefined) this.acks.delete(id);
    }

    let packet: string;
    if (hasAck) {
      const id = this.ackId++;
      this.acks.set(id, last as (...a: unknown[]) => void);
      packet = `42${id}${JSON.stringify([event, ...args.slice(0, -1)])}`;
    } else {
      packet = `42${JSON.stringify([event, ...args])}`;
    }
    this.ws.send(packet);
    return this;
  }

  private handleEnginePacket(ws: WebSocket, raw: string) {
    if (!raw) return;
    const engineType = raw[0];
    const body = raw.slice(1);

    if (engineType === "0") {
      try {
        const info = JSON.parse(body) as {
          pingInterval?: number;
          pingTimeout?: number;
        };
        this.pingTimeoutMs =
          (info.pingInterval ?? 45_000) + (info.pingTimeout ?? 20_000);
        this.resetPingWatchdog();
      } catch {
        // ignore malformed handshake JSON
      }
      const authJson = this.opts.auth ? JSON.stringify(this.opts.auth) : "";
      ws.send(`40${authJson}`);
      return;
    }

    if (engineType === "1") {
      ws.close();
      return;
    }

    if (engineType === "2") {
      this.resetPingWatchdog();
      if (ws.readyState === WebSocket.OPEN) ws.send("3");
      return;
    }

    if (engineType === "4") {
      this.resetPingWatchdog();
      this.handleSocketPacket(body);
    }
  }

  private handleSocketPacket(body: string) {
    if (!body) return;
    const sockType = body[0];
    const rest = body.slice(1);

    if (sockType === "0") {
      this.attempts = 0;
      this.connected = true;
      this.emitLocal("connect");
      return;
    }

    if (sockType === "1") {
      this.connected = false;
      this.emitLocal("disconnect", "io server disconnect");
      return;
    }

    if (sockType === "2") {
      const [, jsonText] = splitPacketIdAndJson(rest);
      try {
        const parsed = JSON.parse(jsonText) as unknown;
        if (Array.isArray(parsed) && typeof parsed[0] === "string") {
          this.emitLocal(parsed[0], ...parsed.slice(1));
        }
      } catch {
        // ignore malformed event payload
      }
      return;
    }

    if (sockType === "3") {
      const [id, jsonText] = splitPacketIdAndJson(rest);
      if (id === null) return;
      const cb = this.acks.get(id);
      if (!cb) return;
      this.acks.delete(id);
      try {
        const parsed = JSON.parse(jsonText) as unknown;
        if (Array.isArray(parsed)) cb(...parsed);
        else cb(parsed);
      } catch {
        cb();
      }
      return;
    }

    if (sockType === "4") {
      let msg = "Connection error";
      try {
        const parsed = JSON.parse(rest) as { message?: string };
        if (parsed?.message) msg = parsed.message;
      } catch {
        // fallback message
      }
      this.connected = false;
      this.emitLocal("connect_error", new Error(msg));
      // The server leaves a refused connection open and silent. Close it, so that another try follows.
      this.ws?.close();
    }
  }

  private scheduleReconnect() {
    if (this.opts.reconnection === false || this.reconnectTimer) return;
    const maxAttempts = this.opts.reconnectionAttempts ?? Infinity;
    if (this.attempts >= maxAttempts) return;

    const baseDelay = Math.min(10_000, 1000 * 2 ** Math.min(this.attempts, 4));
    const jitter = Math.floor(Math.random() * 250);
    this.attempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closedManually) return;
      (this.io as unknown as { emitLocal: (e: string, ...a: unknown[]) => void }).emitLocal(
        "reconnect_attempt",
        this.attempts,
      );
      this.connect();
    }, baseDelay + jitter);
  }

  private clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private resetPingWatchdog() {
    this.clearPingWatchdog();
    this.pingTimer = setTimeout(() => {
      this.ws?.close();
    }, this.pingTimeoutMs);
  }

  private clearPingWatchdog() {
    if (this.pingTimer) {
      clearTimeout(this.pingTimer);
      this.pingTimer = null;
    }
  }
}

export function io(url: string, opts?: SocketOptions): Socket {
  return new Socket(url, opts);
}
