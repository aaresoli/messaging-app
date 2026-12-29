import http from "node:http";
import type net from "node:net";
import { io as ioc, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_COOKIE, createAccessToken } from "../src/auth/tokens.js";
import {
  W3_ACK_SUBTYPE,
  W3_MAGIC,
  decodeClientW3Packet,
  decodeW3Packet,
  encodeW3Ack,
  encodeW3Event,
  hybridSocketParser,
} from "../src/realtime/binaryParser.js";
import {
  WIRE_BINARY_VERSION,
  WIRE_EVENT,
  WIRE_VERSION,
  b64ToUuid,
  decodeMsgFlags,
  encodeMsgFlags,
  encodeSendAck,
  encodeWireChatUpdated,
  encodeWireMessageNew,
  encodeWirePresence,
  uuidToB64,
} from "../src/realtime/socketWire.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const U4 = "44444444-4444-4444-8444-444444444444";
const U5 = "55555555-5555-4555-8555-555555555555";
const C1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const C2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const chatMemberships = new Map<string, string[]>([
  [C1, [U1, U2, U5]],
  [C2, [U3, U4]],
]);

const mocks = vi.hoisted(() => {
  let msgSeq = 0;
  return {
    nextMsgSeq: () => ++msgSeq,
    poolQuery: vi.fn(),
    userUpdate: vi.fn(),
    chatMemberFindMany: vi.fn(),
    invalidateUserProfile: vi.fn(),
  };
});

vi.mock("../src/db/prisma.js", () => ({
  pool: {
    query: mocks.poolQuery,
  },
  prisma: {
    user: { update: mocks.userUpdate },
    chatMember: { findMany: mocks.chatMemberFindMany },
  },
}));

vi.mock("../src/services/cache.js", () => ({
  invalidateUserProfile: mocks.invalidateUserProfile,
}));

vi.mock("../src/services/chat.service.js", () => ({
  getChatMemberIds: vi.fn(async (chatId: string) => chatMemberships.get(chatId) ?? []),
  assertChatMember: vi.fn(async (chatId: string, userId: string) => {
    const members = chatMemberships.get(chatId) ?? [];
    if (!members.includes(userId)) {
      throw new Error("NOT_CHAT_MEMBER");
    }
    return { chatId, userId };
  }),
  markChatRead: vi.fn(async () => "2026-05-27T10:05:00.000Z"),
  sendMessageFast: vi.fn(
    async (
      userId: string,
      chatId: string,
      input: { content?: string; type: string; clientMessageId?: string },
    ) => {
      const seq = mocks.nextMsgSeq();
      const id = `99999999-9999-4999-8999-${String(seq).padStart(12, "0")}`;
      const memberIds = chatMemberships.get(chatId) ?? [userId];
      return {
        message: {
          id,
          chatId,
          senderId: userId,
          content: input.content ?? "",
          type: input.type,
          status: "SENT",
          clientMessageId: input.clientMessageId,
          createdAt: "2026-05-27T10:00:00.123Z",
          sender: {
            id: userId,
            firstName: "User",
            lastName: userId.slice(0, 4),
          },
        },
        memberIds,
        created: input.content !== "already stored",
      };
    },
  ),
}));

import { attachSocketServer } from "../src/realtime/socket.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const connectClient = (
  port: number,
  userId: string,
  opts: { wireV2?: boolean; wireV3?: boolean; queryWire2?: boolean } = {},
): Promise<ClientSocket> =>
  new Promise((resolve, reject) => {
    const token = createAccessToken({ id: userId, email: `${userId}@example.com` });
    const socket = ioc(`http://127.0.0.1:${port}`, {
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      extraHeaders: {
        cookie: `${ACCESS_COOKIE}=${token}`,
      },
      ...(opts.wireV3 ? { auth: { w: WIRE_BINARY_VERSION }, parser: hybridSocketParser } : {}),
      ...(opts.wireV2 ? { auth: { w: WIRE_VERSION } } : {}),
      ...(opts.queryWire2 ? { query: { w: String(WIRE_VERSION) } } : {}),
    });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });

const createTrackedServer = async () => {
  const server = http.createServer();
  const tcpSockets = new Set<net.Socket>();
  const closedTotals = { read: 0, written: 0 };

  server.on("connection", (sock) => {
    tcpSockets.add(sock);
    sock.once("close", () => {
      closedTotals.read += sock.bytesRead;
      closedTotals.written += sock.bytesWritten;
      tcpSockets.delete(sock);
    });
  });

  attachSocketServer(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as net.AddressInfo;

  const getBytes = () => {
    let read = closedTotals.read;
    let written = closedTotals.written;
    for (const sock of tcpSockets) {
      read += sock.bytesRead;
      written += sock.bytesWritten;
    }
    return { read, written, total: read + written };
  };

  const close = () =>
    new Promise<void>((resolve) => {
      for (const sock of tcpSockets) sock.destroy();
      server.close(() => resolve());
    });

  return { port: addr.port, getBytes, close };
};

const oversizedCountFrame = () => {
  const frame = Buffer.from(encodeW3Ack(W3_ACK_SUBTYPE.CJ, 0, [1, 0, [[0, ""]]]));
  frame[frame.length - 3] = 0x7f;
  return frame;
};

/** Opens a raw connection without signing in, sends one frame, and resolves when it is closed. */
const sendRawFrame = (port: number, frame: Uint8Array) =>
  new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
    const timer = setTimeout(() => reject(new Error("Connection stayed open")), 3_000);
    ws.onmessage = () => ws.send(frame);
    ws.onclose = () => {
      clearTimeout(timer);
      resolve();
    };
  });

describe("socket wire codec", () => {
  it("round-trips UUIDs to 22-char base64url and passes through non-UUIDs", () => {
    const samples = [
      "00000000-0000-0000-0000-000000000000",
      "ffffffff-ffff-ffff-ffff-ffffffffffff",
      "550e8400-e29b-41d4-a716-446655440000",
      U1,
      U2,
      C1,
    ];
    for (const uuid of samples) {
      const b64 = uuidToB64(uuid);
      expect(b64).toHaveLength(22);
      expect(b64ToUuid(b64)).toBe(uuid.toLowerCase());
    }
    expect(uuidToB64("550E8400-E29B-41D4-A716-446655440000")).toBe(
      uuidToB64("550e8400-e29b-41d4-a716-446655440000"),
    );
    expect(uuidToB64("chat-1")).toBe("chat-1");
    expect(b64ToUuid("client-msg-12345678901")).toBe("client-msg-12345678901");
  });

  it("packs and unpacks message type and status flags losslessly", () => {
    const types = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "FILE"] as const;
    const statuses = ["SENT", "DELIVERED", "READ", "SENDING", "FAILED"] as const;
    expect(encodeMsgFlags("TEXT", "SENT")).toBe(0);
    for (const type of types) {
      for (const status of statuses) {
        expect(decodeMsgFlags(encodeMsgFlags(type, status))).toEqual({
          type,
          status,
        });
      }
    }
  });

  it("encodes compact message, ack, and presence tuples omitting defaults/nulls", () => {
    const ts = "2026-05-27T10:00:00.123Z";
    const tsMs = Date.parse(ts);
    const msgTuple = encodeWireMessageNew(
      {
        id: U1,
        chatId: C1,
        senderId: U2,
        content: "hello",
        type: "TEXT",
        status: "SENT",
        clientMessageId: U3,
        createdAt: ts,
      },
      0,
      1,
      42,
      false,
    );
    expect(msgTuple).toEqual([uuidToB64(U1), 0, 1, "hello", 42]);

    const imgTuple = encodeWireMessageNew(
      {
        id: U1,
        chatId: C1,
        senderId: U2,
        content: "https://cdn/img.png",
        type: "IMAGE",
        status: "SENT",
        clientMessageId: U3,
        createdAt: ts,
        media: { url: "https://cdn/img.png", mimeType: "image/png", size: 42 },
      },
      0,
      uuidToB64(U2),
      tsMs,
      true,
    );
    expect(imgTuple).toEqual([
      uuidToB64(U1),
      0,
      uuidToB64(U2),
      "https://cdn/img.png",
      tsMs,
      1,
      uuidToB64(U3),
      ["https://cdn/img.png", "image/png", 42],
    ]);

    expect(
      encodeWireChatUpdated(
        { id: U1, senderId: U2, content: "hi", type: "TEXT", status: "SENT", createdAt: ts },
        uuidToB64(C1),
        1,
        42,
      ),
    ).toEqual([uuidToB64(C1), uuidToB64(U1), 1, "hi", 42]);

    expect(encodeSendAck(U1, ts, "SENT", tsMs - 55)).toEqual([1, uuidToB64(U1), 55]);
    expect(encodeSendAck(U1, ts, "READ")).toEqual([1, uuidToB64(U1), tsMs, 2]);
    expect(encodeWirePresence(0, true, new Date(tsMs))).toEqual([0, 1]);
    expect(encodeWirePresence(0, false, new Date(tsMs), tsMs - 99)).toEqual([0, 0, 99]);
  });

  it("encodes and decodes w=3 0xB3 binary frames losslessly", () => {
    const tsMs = Date.parse("2026-05-27T10:00:00.123Z");
    const tsFrame = encodeW3Event("ts", 0)!;
    expect(tsFrame[0]).toBe(W3_MAGIC);
    expect(tsFrame.length).toBe(3);
    expect(decodeW3Packet(tsFrame).data).toEqual(["ts", 0]);

    const mnFrame = encodeW3Event("mn", [U1, 0, 0, "hello binary", 42])!;
    expect(mnFrame[0]).toBe(W3_MAGIC);
    expect(decodeW3Packet(mnFrame).data).toEqual(["mn", [U1, 0, 0, "hello binary", 42]]);

    const msFrame = encodeW3Event("ms", [0, "hi", "a10"], 7)!;
    expect(decodeW3Packet(msFrame)).toMatchObject({ id: 7, data: ["ms", [0, "hi", "a10"]] });

    const cjAck = encodeW3Ack(W3_ACK_SUBTYPE.CJ, 0, [1, 0, tsMs, [[0, U1]]]);
    expect(decodeW3Packet(cjAck)).toMatchObject({
      id: 0,
      data: [[1, 0, tsMs, [[0, U1]]]],
    });
  });

  it("rejects truncated frames instead of reading past the end", () => {
    const frames = [
      encodeW3Event("cj", [C1], 1)!,
      encodeW3Event("cl", C1)!,
      encodeW3Event("ms", [C1, "hello", U1], 7)!,
      encodeW3Event("mn", [U1, C1, [0, U2], "hello", 42, 1, U3, ["https://x/y", "image/png", 9]])!,
      encodeW3Event("cu", [C1, U1, [0, U2], "hello", 42, 1, ["https://x/y", "image/png", 9]])!,
      encodeW3Event("pu", [[0, U1], 0, 42])!,
      encodeW3Event("sn", "chat-membership")!,
      encodeW3Ack(W3_ACK_SUBTYPE.CJ, 1, [1, 0, 42, [[0, U1], [1, U2]]]),
      encodeW3Ack(W3_ACK_SUBTYPE.MS, 1, [1, U1, 42]),
      encodeW3Ack(W3_ACK_SUBTYPE.MR, 1, [1, 42]),
    ];
    for (const frame of frames) {
      expect(() => decodeW3Packet(frame)).not.toThrow();
      for (let end = 1; end < frame.length; end++) {
        expect(() => decodeW3Packet(frame.subarray(0, end))).toThrow();
      }
    }
    // These two may end after the chat, so only the cut points inside a field must fail.
    for (const frame of [encodeW3Event("ts", [C1, U1])!, encodeW3Event("mr", [C1, U1, 42])!]) {
      for (let end = 1; end < frame.length; end++) {
        if (end === 19) continue;
        expect(() => decodeW3Packet(frame.subarray(0, end))).toThrow();
      }
    }
  });

  it("rejects a member count the frame cannot hold", () => {
    expect(() => decodeW3Packet(oversizedCountFrame())).toThrow("Invalid member count");
  });

  it("accepts only client events from clients", () => {
    for (const frame of [
      encodeW3Event("cj", [C1], 1)!,
      encodeW3Event("cl", C1)!,
      encodeW3Event("ts", 0)!,
      encodeW3Event("tp", 0)!,
      encodeW3Event("ms", [0, "hi"], 2)!,
      encodeW3Event("mr", 0, 3)!,
    ]) {
      expect(decodeClientW3Packet(frame)).toEqual(decodeW3Packet(frame));
    }
    for (const frame of [
      encodeW3Event("mn", [U1, 0, 0, "x", 1])!,
      encodeW3Event("cu", [0, U1, 0, "x", 1])!,
      encodeW3Event("pu", [0, 1])!,
      encodeW3Event("sn", "x")!,
      encodeW3Ack(W3_ACK_SUBTYPE.MR, 1, [1, 42]),
    ]) {
      expect(() => decodeClientW3Packet(frame)).toThrow("not allowed");
    }
  });

  it("survives random frames", () => {
    let seed = 1;
    const next = () => (seed = (seed * 48271) % 2147483647);
    for (let i = 0; i < 20_000; i++) {
      const frame = Uint8Array.from({ length: 2 + (next() % 60) }, () => next() & 0xff);
      frame[0] = W3_MAGIC;
      try {
        expect(JSON.stringify(decodeW3Packet(frame)).length).toBeLessThan(2_000);
      } catch (error) {
        expect((error as Error).name).toBe("Error");
      }
    }
  });
});

describe("socket.io wire protocol & scoped presence integration", () => {
  const activeClients: ClientSocket[] = [];
  const activeServers: Array<{ close: () => Promise<void> }> = [];

  beforeEach(() => {
    mocks.poolQuery.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM "ChatMember"')) {
        const uid = String(params[0]);
        const peers = new Set<string>();
        for (const members of chatMemberships.values()) {
          if (members.includes(uid)) {
            for (const m of members) {
              if (m !== uid) peers.add(m);
            }
          }
        }
        return { rows: Array.from(peers).map((userId) => ({ userId })) };
      }
      return { rows: [] };
    });
  });

  afterAll(async () => {
    for (const c of activeClients) c.disconnect();
    for (const s of activeServers) await s.close();
  });

  it("closes only the connection that sent a bad frame", async () => {
    const srv = await createTrackedServer();
    activeServers.push(srv);
    const healthy = await connectClient(srv.port, U1, { wireV3: true });
    activeClients.push(healthy);

    const chat = encodeW3Event("cj", [C1], 1)!;
    await Promise.all(
      [
        oversizedCountFrame(),
        chat.subarray(0, chat.length - 1),
        encodeW3Event("sn", "x")!,
        Uint8Array.of(W3_MAGIC, 0xff, 0xff),
      ].map((frame) => sendRawFrame(srv.port, frame)),
    );

    expect(healthy.connected).toBe(true);
    const ack = await healthy.timeout(2_000).emitWithAck(WIRE_EVENT.CHAT_JOIN, [C1]);
    expect(ack[0]).toBe(1);
    healthy.disconnect();
    await srv.close();
  });

  it("confirms a repeated message without sending it out again", async () => {
    const srv = await createTrackedServer();
    activeServers.push(srv);
    const sender = await connectClient(srv.port, U1, { wireV2: true });
    const receiver = await connectClient(srv.port, U2, { wireV2: true });
    activeClients.push(sender, receiver);
    await receiver.emitWithAck(WIRE_EVENT.CHAT_JOIN, [uuidToB64(C1)]);
    const received: unknown[][] = [];
    receiver.on(WIRE_EVENT.MESSAGE_NEW, (tuple) => received.push(tuple));
    const send = (content: string) =>
      sender.emitWithAck(WIRE_EVENT.MESSAGE_SEND, [uuidToB64(C1), content, uuidToB64(U3)]);
    expect((await send("already stored"))[0]).toBe(1);
    expect((await send("new"))[0]).toBe(1);
    await wait(50);
    expect(received.map((tuple) => tuple[3])).toEqual(["new"]);
    sender.disconnect();
    receiver.disconnect();
    await srv.close();
  });

  it("ignores a last argument that is not a callback", async () => {
    const srv = await createTrackedServer();
    activeServers.push(srv);
    const client = await connectClient(srv.port, U1);
    activeClients.push(client);
    const failures: unknown[] = [];
    const onFailure = (reason: unknown) => failures.push(reason);
    process.on("unhandledRejection", onFailure);
    for (const event of ["chat:join", "message:new", "message:read"]) {
      client.emit(event, { chatId: C1, content: "hi" }, "not a callback");
      client.emit(event, null, "not a callback");
    }
    await wait(100);
    process.off("unhandledRejection", onFailure);
    expect(failures).toEqual([]);
    expect(client.connected).toBe(true);
    client.disconnect();
    await srv.close();
  });

  it("scopes presence updates strictly to users sharing a chat and omits lastSeen when online", async () => {
    const srv = await createTrackedServer();
    activeServers.push(srv);

    const c2 = await connectClient(srv.port, U2, { wireV2: true });
    const c3 = await connectClient(srv.port, U3, { wireV2: true });
    const c4 = await connectClient(srv.port, U4, { wireV2: true });
    activeClients.push(c2, c3, c4);
    await wait(50);

    const u2Events: unknown[] = [];
    const u3Events: unknown[] = [];
    const u4Events: unknown[] = [];
    c2.on(WIRE_EVENT.PRESENCE_UPDATE, (p) => u2Events.push(p));
    c3.on(WIRE_EVENT.PRESENCE_UPDATE, (p) => u3Events.push(p));
    c4.on(WIRE_EVENT.PRESENCE_UPDATE, (p) => u4Events.push(p));

    const c1 = await connectClient(srv.port, U1, { wireV2: true });
    activeClients.push(c1);
    await wait(80);

    // U1 shares C1 with U2 only (not U3 or U4); first pu defines [userAlias, userB64]
    expect(u2Events).toEqual([[[0, uuidToB64(U1)], 1]]);
    expect(u3Events).toEqual([]);
    expect(u4Events).toEqual([]);

    // Disconnect U1 and verify offline presence after 1500ms debounce uses integer userAlias 0
    c1.disconnect();
    await wait(1650);

    expect(u2Events).toHaveLength(2);
    const offlineEvent = u2Events[1] as [number, number, number];
    expect(offlineEvent[0]).toBe(0);
    expect(offlineEvent[1]).toBe(0);
    expect(typeof offlineEvent[2]).toBe("number");
    expect(u3Events).toEqual([]);
    expect(u4Events).toEqual([]);

    c2.disconnect();
    c3.disconnect();
    c4.disconnect();
    await srv.close();
  });

  it("negotiates w=2 aliases and compact tuples while preserving w=1 compatibility", async () => {
    const srv = await createTrackedServer();
    activeServers.push(srv);

    const c1 = await connectClient(srv.port, U1, { wireV2: true });
    const c2 = await connectClient(srv.port, U2, { queryWire2: true });
    const c5 = await connectClient(srv.port, U5, { wireV2: false }); // legacy w=1 unjoined
    activeClients.push(c1, c2, c5);

    const joinAck1 = (await new Promise<unknown>((resolve) =>
      c1.emit(WIRE_EVENT.CHAT_JOIN, [uuidToB64(C1)], resolve),
    )) as [number, number, number, Array<[number, string]>];
    const joinAck2 = (await new Promise<unknown>((resolve) =>
      c2.emit(WIRE_EVENT.CHAT_JOIN, [uuidToB64(C1)], resolve),
    )) as [number, number, number, Array<[number, string]>];
    expect(joinAck1[0]).toBe(1);
    expect(joinAck1[1]).toBe(0);
    expect(typeof joinAck1[2]).toBe("number");
    const u1AliasOnC1 = joinAck1[3].find(([, b]) => b === uuidToB64(U1))?.[0];
    expect(typeof u1AliasOnC1).toBe("number");
    expect(joinAck2[0]).toBe(1);
    expect(joinAck2[1]).toBe(0);
    const u1AliasOnC2 = joinAck2[3]?.find(([, b]) => b === uuidToB64(U1))?.[0] ?? 0;
    const t0_c1 = joinAck1[2];
    const t0_c2 = joinAck2[2];

    const c2TypingStart = new Promise<unknown>((resolve) =>
      c2.once(WIRE_EVENT.TYPING_START, resolve),
    );
    const c2TypingStop = new Promise<unknown>((resolve) =>
      c2.once(WIRE_EVENT.TYPING_STOP, resolve),
    );
    c1.emit(WIRE_EVENT.TYPING_START, 0);
    c1.emit(WIRE_EVENT.TYPING_STOP, 0);
    expect(await c2TypingStart).toEqual([0, u1AliasOnC2]);
    expect(await c2TypingStop).toEqual([0, u1AliasOnC2]);

    const c2MsgPromise = new Promise<unknown>((resolve) =>
      c2.once(WIRE_EVENT.MESSAGE_NEW, resolve),
    );
    const c5UpdatedPromise = new Promise<unknown>((resolve) =>
      c5.once("chat:updated", resolve),
    );

    const clientMsgId = "77777777-7777-4777-8777-777777777777";
    const sendAck = await new Promise<unknown>((resolve) =>
      c1.emit(WIRE_EVENT.MESSAGE_SEND, [0, "Compact hello!", uuidToB64(clientMsgId)], resolve),
    );
    expect(Array.isArray(sendAck)).toBe(true);
    const ackArr = sendAck as [number, string, number];
    expect(ackArr[0]).toBe(1);
    expect(ackArr[1]).toHaveLength(22);
    const msgTsMs = Date.parse("2026-05-27T10:00:00.123Z");
    expect(t0_c1 + ackArr[2]).toBe(msgTsMs);

    const c2Msg = (await c2MsgPromise) as unknown[];
    expect(c2Msg).toEqual([
      ackArr[1],
      0,
      u1AliasOnC2,
      "Compact hello!",
      msgTsMs - t0_c2,
    ]);

    const c5Updated = (await c5UpdatedPromise) as {
      chatId: string;
      lastMessage: { id: string; content: string };
    };
    expect(c5Updated.chatId).toBe(C1);
    expect(c5Updated.lastMessage.id).toBe(b64ToUuid(ackArr[1]));
    expect(c5Updated.lastMessage.content).toBe("Compact hello!");

    const c2ReadPromise = new Promise<unknown>((resolve) =>
      c2.once(WIRE_EVENT.MESSAGE_READ, resolve),
    );
    c1.emit(WIRE_EVENT.MESSAGE_READ, 0);
    expect(await c2ReadPromise).toEqual([
      0,
      u1AliasOnC2,
      Date.parse("2026-05-27T10:05:00.000Z") - t0_c2,
    ]);

    c1.disconnect();
    c2.disconnect();
    c5.disconnect();
    await srv.close();
  });

  it("sends a chat event once to every device of the named users only, whatever format they use", async () => {
    const srv = await createTrackedServer();
    activeServers.push(srv);
    const devices = [
      await connectClient(srv.port, U1, { wireV3: true }),
      await connectClient(srv.port, U1, { wireV2: true }),
      await connectClient(srv.port, U2, { wireV2: false }),
    ];
    const outsider = await connectClient(srv.port, U3, { wireV3: true });
    activeClients.push(...devices, outsider);

    const got = [...devices, outsider].map(() => [] as unknown[]);
    [...devices, outsider].forEach((client, i) =>
      client.on(WIRE_EVENT.CHAT_EVENT, (event) => got[i].push(event)),
    );
    const { emitChatEvent } = await import("../src/realtime/socket.js");
    const event = { type: "test", chatId: C1, data: { n: 1 } };
    emitChatEvent([U1, U2], event);

    await vi.waitFor(() => expect(got.slice(0, 3)).toEqual([[event], [event], [event]]));
    expect(got[3]).toEqual([]);
  });

  it("supports mixed w=3 binary, w=2 JSON, and w=1 legacy clients in the same chat", async () => {
    const srv = await createTrackedServer();
    activeServers.push(srv);

    const c1 = await connectClient(srv.port, U1, { wireV3: true });
    const c2 = await connectClient(srv.port, U2, { wireV2: true });
    const c5 = await connectClient(srv.port, U5, { wireV2: false });
    activeClients.push(c1, c2, c5);

    const ack1 = (await new Promise<unknown>((r) =>
      c1.emit(WIRE_EVENT.CHAT_JOIN, [C1], r),
    )) as [number, number, number, Array<[number, string]>];
    const ack2 = (await new Promise<unknown>((r) =>
      c2.emit(WIRE_EVENT.CHAT_JOIN, [uuidToB64(C1)], r),
    )) as [number, number, number, Array<[number, string]>];
    expect(ack1[0]).toBe(1);
    expect(ack1[1]).toBe(0);
    expect(ack2[0]).toBe(1);

    const c2Got = new Promise<unknown[]>((r) => c2.once(WIRE_EVENT.MESSAGE_NEW, r));
    const c5Got = new Promise<{ chatId: string; lastMessage: { content: string } }>((r) =>
      c5.once("chat:updated", r),
    );
    const sendAck = (await new Promise<unknown>((r) =>
      c1.emit(WIRE_EVENT.MESSAGE_SEND, [0, "Binary w3!", "k10"], r),
    )) as [number, string, number];
    expect(sendAck[0]).toBe(1);
    expect((await c2Got)[3]).toBe("Binary w3!");
    expect((await c5Got).lastMessage.content).toBe("Binary w3!");

    c1.disconnect();
    c2.disconnect();
    c5.disconnect();
    await srv.close();
  });

  it("achieves >50% real TCP wire-byte reduction in w=3 binary vs legacy w=1 session", async () => {
    const runSession = async (mode: "w1" | "w2" | "w3") => {
      const srv = await createTrackedServer();
      const opts =
        mode === "w3" ? { wireV3: true } : mode === "w2" ? { wireV2: true } : {};
      const s1 = await connectClient(srv.port, U1, opts);
      const s2 = await connectClient(srv.port, U2, opts);
      const s3 = await connectClient(srv.port, U3, opts);
      const s4 = await connectClient(srv.port, U4, opts);
      const s5 = await connectClient(srv.port, U5, opts);
      await wait(30);
      const afterConnect = srv.getBytes();

      if (mode !== "w1") {
        await Promise.all([
          new Promise((r) =>
            s1.emit(WIRE_EVENT.CHAT_JOIN, [mode === "w3" ? C1 : uuidToB64(C1)], r),
          ),
          new Promise((r) =>
            s2.emit(WIRE_EVENT.CHAT_JOIN, [mode === "w3" ? C1 : uuidToB64(C1)], r),
          ),
        ]);
        for (let i = 0; i < 10; i++) {
          const clientMsgId =
            mode === "w3"
              ? `k9a2${i}`
              : uuidToB64(`88888888-8888-4888-8888-${String(i).padStart(12, "0")}`);
          const peerGot = new Promise<void>((r) => s2.once(WIRE_EVENT.MESSAGE_NEW, () => r()));
          const unjoinedGot = new Promise<void>((r) => s5.once(WIRE_EVENT.CHAT_UPDATED, () => r()));
          await new Promise<void>((r) =>
            s1.emit(
              WIRE_EVENT.MESSAGE_SEND,
              [0, `Message number ${i} over compact wire`, clientMsgId],
              () => r(),
            ),
          );
          await Promise.all([peerGot, unjoinedGot]);
        }
        for (let i = 0; i < 5; i++) {
          const pStart = new Promise<void>((r) => s2.once(WIRE_EVENT.TYPING_START, () => r()));
          s1.emit(WIRE_EVENT.TYPING_START, 0);
          await pStart;
          const pStop = new Promise<void>((r) => s2.once(WIRE_EVENT.TYPING_STOP, () => r()));
          s1.emit(WIRE_EVENT.TYPING_STOP, 0);
          await pStop;
        }
        for (let i = 0; i < 3; i++) {
          const pRead = new Promise<void>((r) => s2.once(WIRE_EVENT.MESSAGE_READ, () => r()));
          s1.emit(WIRE_EVENT.MESSAGE_READ, 0);
          await pRead;
        }
      } else {
        await Promise.all([
          new Promise((r) => s1.emit("chat:join", { chatId: C1 }, r)),
          new Promise((r) => s2.emit("chat:join", { chatId: C1 }, r)),
        ]);
        for (let i = 0; i < 10; i++) {
          const clientMsgId = `88888888-8888-4888-8888-${String(i).padStart(12, "0")}`;
          const peerGot = new Promise<void>((r) => s2.once("message:new", () => r()));
          const unjoinedGot = new Promise<void>((r) => s5.once("chat:updated", () => r()));
          await new Promise<void>((r) =>
            s1.emit(
              "message:new",
              {
                chatId: C1,
                content: `Message number ${i} over compact wire`,
                clientMessageId: clientMsgId,
              },
              () => r(),
            ),
          );
          await Promise.all([peerGot, unjoinedGot]);
        }
        for (let i = 0; i < 5; i++) {
          const pStart = new Promise<void>((r) => s2.once("typing:start", () => r()));
          s1.emit("typing:start", { chatId: C1 });
          await pStart;
          const pStop = new Promise<void>((r) => s2.once("typing:stop", () => r()));
          s1.emit("typing:stop", { chatId: C1 });
          await pStop;
        }
        for (let i = 0; i < 3; i++) {
          const pRead = new Promise<void>((r) => s2.once("message:read", () => r()));
          s1.emit("message:read", { chatId: C1 });
          await pRead;
        }
      }

      await wait(50);
      const totalBytes = srv.getBytes();
      const eventBytes = {
        read: totalBytes.read - afterConnect.read,
        written: totalBytes.written - afterConnect.written,
        total: totalBytes.total - afterConnect.total,
      };
      s1.disconnect();
      s2.disconnect();
      s3.disconnect();
      s4.disconnect();
      s5.disconnect();
      await srv.close();
      return { totalBytes, eventBytes, afterConnect };
    };

    const legacy = await runSession("w1");
    const wireV2 = await runSession("w2");
    const wireV3 = await runSession("w3");

    const w3TotalSavingsPct =
      ((legacy.totalBytes.total - wireV3.totalBytes.total) / legacy.totalBytes.total) * 100;
    const w3EventSavingsPct =
      ((legacy.eventBytes.total - wireV3.eventBytes.total) / legacy.eventBytes.total) * 100;
    console.info(
      `[socket-wire-test] total: w1=${legacy.totalBytes.total}B w2=${wireV2.totalBytes.total}B w3=${wireV3.totalBytes.total}B (${w3TotalSavingsPct.toFixed(1)}% saved) | events-only: w1=${legacy.eventBytes.total}B w2=${wireV2.eventBytes.total}B w3=${wireV3.eventBytes.total}B (${w3EventSavingsPct.toFixed(1)}% saved)`,
    );
    expect(wireV3.totalBytes.total).toBeLessThan(wireV2.totalBytes.total);
    expect(wireV3.eventBytes.total).toBeLessThan(legacy.eventBytes.total * 0.5);
  });
});
