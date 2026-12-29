import http from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { pool, prisma } from "./db/prisma.js";
import { attachSocketServer } from "./realtime/socket.js";
import { createShutdown } from "./shutdown.js";

const app = createApp();
const server = http.createServer(app);

const io = attachSocketServer(server);

server.listen(env.PORT, "0.0.0.0", () => {
  logger.info(`Server running on http://0.0.0.0:${env.PORT}`);
});

const shutdown = createShutdown({
  server,
  io,
  closeDatabase: async () => {
    await prisma.$disconnect();
    // Prisma leaves a pool it was given open.
    await pool.end();
  },
});

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
