import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "./query";
import { Socket } from "./socketClient";
import { emitWithReply } from "./socketSend";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static opened: FakeWebSocket[] = [];
  readyState = 1;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeWebSocket.opened.push(this);
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  receive(data: string) {
    this.onmessage?.({ data });
  }
}

const connect = () => {
  const socket = new Socket("http://localhost:3000");
  const ws = FakeWebSocket.opened[FakeWebSocket.opened.length - 1];
  ws.receive('0{"pingInterval":25000,"pingTimeout":20000}');
  return { socket, ws };
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.opened = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a dropped connection", () => {
  it("answers a send when the server does", async () => {
    const { socket, ws } = connect();
    ws.receive('40{"sid":"x"}');
    const sent = emitWithReply(socket, "hello", ["hi"]);
    ws.receive("430[1]");
    await expect(sent).resolves.toEqual({ reply: 1 });
  });

  it("does not leave a send waiting when the connection drops", async () => {
    const { socket, ws } = connect();
    ws.receive('40{"sid":"x"}');
    const sent = emitWithReply(socket, "hello", ["hi"]);
    ws.close();
    await expect(sent).resolves.toBeNull();
  });

  it("does not wait forever for a server that has gone quiet", async () => {
    const { socket, ws } = connect();
    ws.receive('40{"sid":"x"}');
    const sent = emitWithReply(socket, "hello", ["hi"], 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(sent).resolves.toBeNull();
  });

  it("tries again after the server refuses the sign-in", async () => {
    const { socket, ws } = connect();
    const refused = vi.fn();
    socket.on("connect_error", refused);
    ws.receive('44{"message":"Authentication required"}');
    expect(refused).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeWebSocket.opened).toHaveLength(2);
    socket.disconnect();
  });

  it("still fetches a chat's missed messages after a live one arrives", async () => {
    const client = new QueryClient();
    client.setQueryData(["messages", "c"], ["old"]);
    await client.invalidateQueries({ queryKey: ["messages"] });
    client.setQueryData(["messages", "c"], ["old", "live"]);
    expect(client.getEntry('["messages","c"]').invalidated).toBe(true);
  });
});
