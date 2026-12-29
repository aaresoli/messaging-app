import { describe, expect, it } from "vitest";
import type { FormattedMessage } from "../src/services/formatters.js";
import {
  encodeWire3Bootstrap,
  encodeWire3Chats,
  encodeWire3MessageAck,
  encodeWire3Messages,
} from "../src/wire/httpWire3.js";
import { decodeWire3 } from "../../messaging-app-frontend/src/lib/httpWire3.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const M1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const M2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const C1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const at = "2026-01-02T03:04:05.000Z";

const user = { id: U1, firstName: "Ana", lastName: "Ruiz", isOnline: true, lastSeen: at };
const message = (id: string, ext?: Record<string, unknown>): FormattedMessage => ({
  id,
  senderId: U1,
  content: "hi",
  type: "TEXT",
  status: "SENT",
  createdAt: at,
  ...(ext ? { ext } : {}),
});
const chat = {
  id: C1,
  name: "Ana",
  isGroup: false,
  lastMessageAt: at,
  unreadCount: 0,
  memberIds: [U1],
  lastMessage: message(M1, { note: "é" }),
  ext: { pinned: true },
};

describe("extra fields on the compact HTTP format", () => {
  it("keeps them on a page of messages, only where they were set", () => {
    const page = { messages: [message(M1), message(M2, { a: [1] })], nextCursor: `${Date.parse(at)}_${M1}` };
    const out = decodeWire3<typeof page>(encodeWire3Messages(page));
    expect(out.messages[0]).not.toHaveProperty("ext");
    expect(out.messages[1].ext).toEqual({ a: [1] });
    expect(out.nextCursor).toBe(page.nextCursor);
  });

  it("keeps them on chats and on each last message", () => {
    const out = decodeWire3<{ chats: Array<typeof chat> }>(
      encodeWire3Chats({ chats: [chat], users: { [U1]: user } }),
    );
    expect(out.chats[0].ext).toEqual({ pinned: true });
    expect(out.chats[0].lastMessage.ext).toEqual({ note: "é" });
  });

  it("keeps them on the first load", () => {
    const out = decodeWire3<{
      chats: Array<typeof chat>;
      activeMessages: { messages: FormattedMessage[] };
    }>(
      encodeWire3Bootstrap({
        authenticated: true,
        csrfToken: "t",
        user: { ...user, email: "a@example.com" },
        chats: [chat],
        users: { [U1]: user },
        activeChatId: C1,
        activeMessages: { messages: [message(M2, { b: 2 })], senders: { [U1]: user }, nextCursor: null },
      }),
    );
    expect(out.chats[0].ext).toEqual({ pinned: true });
    expect(out.activeMessages.messages[0].ext).toEqual({ b: 2 });
  });

  it("keeps them on a send reply, and leaves the short reply unchanged", () => {
    const out = decodeWire3<{ message: FormattedMessage }>(
      encodeWire3MessageAck(message(M1, { a: 1 })),
    );
    expect(out.message).toMatchObject({ content: "hi", ext: { a: 1 } });
    expect(encodeWire3MessageAck(message(M1)).length).toBeLessThan(26);
  });

  it("adds no bytes when there are none", () => {
    const plain = encodeWire3Messages({ messages: [message(M1)], nextCursor: null });
    const withExt = encodeWire3Messages({ messages: [message(M1, { a: 1 })], nextCursor: null });
    expect(withExt.subarray(0, plain.length).equals(plain)).toBe(true);
  });
});
