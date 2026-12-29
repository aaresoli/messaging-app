import type { Socket } from "socket.io";

// One entry per signed-in browser: all its tabs share the session ID inside their sign-in token.
const socketsBySession = new Map<string, Set<Socket>>();
const expiryTimers = new WeakMap<Socket, ReturnType<typeof setTimeout>>();

const closeAt = (socket: Socket, expiresAtMs: number) => {
  clearTimeout(expiryTimers.get(socket));
  const timer = setTimeout(() => {
    socket.data.signInExpired = true;
    socket.disconnect(true);
  }, expiresAtMs - Date.now());
  timer.unref();
  expiryTimers.set(socket, timer);
};

/** Closes the socket when its sign-in runs out. The client then renews it and reconnects. */
export const trackSessionSocket = (
  socket: Socket,
  session: { sessionId?: string; expiresAtMs: number },
) => {
  closeAt(socket, session.expiresAtMs);
  const { sessionId } = session;
  if (sessionId) {
    const sockets = socketsBySession.get(sessionId) ?? new Set();
    socketsBySession.set(sessionId, sockets.add(socket));
  }
  socket.on("disconnect", () => {
    clearTimeout(expiryTimers.get(socket));
    if (!sessionId) return;
    const sockets = socketsBySession.get(sessionId);
    sockets?.delete(socket);
    if (sockets?.size === 0) socketsBySession.delete(sessionId);
  });
};

export const renewSessionSockets = (sessionId: string | undefined, expiresAtMs: number) => {
  if (!sessionId) return;
  for (const socket of socketsBySession.get(sessionId) ?? []) closeAt(socket, expiresAtMs);
};

export const closeSessionSockets = (sessionId: string | undefined) => {
  if (!sessionId) return;
  for (const socket of [...(socketsBySession.get(sessionId) ?? [])]) socket.disconnect(true);
};
