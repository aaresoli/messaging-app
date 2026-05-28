import { describe, expect, it } from "vitest";
import {
  createOptimisticMessage,
  getMessageStatusLabel,
  shouldEmitTyping,
} from "./messages";
import type { User } from "../types";

const user: User = {
  id: "user-1",
  firstName: "Alex",
  lastName: "Reed",
};

describe("message helpers", () => {
  it("throttles typing emits", () => {
    expect(shouldEmitTyping(undefined, 10_000)).toBe(true);
    expect(shouldEmitTyping(10_000, 10_500)).toBe(false);
    expect(shouldEmitTyping(10_000, 11_500)).toBe(true);
  });

  it("builds optimistic image messages with one reusable object URL", () => {
    const file = new File(["image"], "avatar.png", { type: "image/png" });
    const message = createOptimisticMessage({
      chatId: "chat-1",
      currentUser: user,
      clientMessageId: "client-1",
      draft: "",
      image: file,
      imageUrl: "blob:preview",
    });

    expect(message).toMatchObject({
      id: "client-1",
      type: "IMAGE",
      status: "SENDING",
      content: "blob:preview",
      media: {
        url: "blob:preview",
        mimeType: "image/png",
      },
    });
  });

  it("labels failed, sending, and read messages", () => {
    const createdAt = "2026-05-27T10:00:00.000Z";

    expect(
      getMessageStatusLabel({
        id: "1",
        chatId: "chat-1",
        senderId: "user-1",
        content: "Hello",
        type: "TEXT",
        status: "FAILED",
        createdAt,
      }),
    ).toBe("failed");

    expect(
      getMessageStatusLabel({
        id: "2",
        chatId: "chat-1",
        senderId: "user-1",
        content: "Hello",
        type: "TEXT",
        status: "SENDING",
        createdAt,
      }),
    ).toBe("sending");

    expect(
      getMessageStatusLabel(
        {
          id: "3",
          chatId: "chat-1",
          senderId: "user-1",
          content: "Hello",
          type: "TEXT",
          status: "SENT",
          createdAt,
        },
        "2026-05-27T10:00:01.000Z",
      ),
    ).toBe("read");
  });
});
