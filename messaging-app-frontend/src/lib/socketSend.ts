import type { Socket } from "./socketClient";

export const SEND_TIMEOUT_MS = 10_000;

/**
 * Sends an event and waits for the server's answer. Gives `null` when the connection drops or no answer
 * comes in time: the server may or may not have it, so the caller must send again with the same id.
 */
export const emitWithReply = (
  socket: Pick<Socket, "on" | "off" | "emit">,
  event: string,
  payload: unknown,
  timeoutMs = SEND_TIMEOUT_MS,
): Promise<{ reply: unknown } | null> =>
  new Promise((resolve) => {
    const finish = (result: { reply: unknown } | null) => {
      clearTimeout(timer);
      socket.off("disconnect", onDrop);
      resolve(result);
    };
    const onDrop = () => finish(null);
    const timer = setTimeout(onDrop, timeoutMs);
    socket.on("disconnect", onDrop);
    socket.emit(event, payload, (reply: unknown) => finish({ reply }));
  });
