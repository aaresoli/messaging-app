import type { Server as HttpServer } from "node:http";
import type { Server as SocketServer } from "socket.io";
import { logger } from "./config/logger.js";

// Fly.io kills a machine 5 seconds after asking it to stop.
export const SHUTDOWN_DEADLINE_MS = 4_000;

export const createShutdown = ({
  server,
  io,
  closeDatabase,
  exit = (code) => process.exit(code),
  deadlineMs = SHUTDOWN_DEADLINE_MS,
}: {
  server: HttpServer;
  io: SocketServer;
  closeDatabase: () => Promise<unknown>;
  exit?: (code: number) => void;
  deadlineMs?: number;
}) => {
  let started = false;

  return async (signal: string) => {
    if (started) return;
    started = true;
    logger.info({ signal }, "Shutting down");

    const deadline = setTimeout(() => {
      logger.error("Shutdown took too long, exiting now");
      exit(1);
    }, deadlineMs);
    // A browser keeps its connection open after its last answer, which would hold the server open.
    const idleSweep = setInterval(() => server.closeIdleConnections(), 50);

    let code = 0;
    try {
      const requestsDone = new Promise<void>((resolve) => server.close(() => resolve()));
      await io.close();
      await requestsDone;
      await closeDatabase();
    } catch (error) {
      logger.error({ err: error }, "Shutdown failed");
      code = 1;
    }
    clearInterval(idleSweep);
    clearTimeout(deadline);
    exit(code);
  };
};
