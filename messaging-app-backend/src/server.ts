import http from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { prisma } from "./db/prisma.js";
import { attachSocketServer } from "./realtime/socket.js";

const app = createApp();
const server = http.createServer(app);

attachSocketServer(server);

server.listen(env.PORT, "0.0.0.0", () => {
  logger.info(`Server running on http://0.0.0.0:${env.PORT}`);
});

const shutdown = async (signal: string) => {
  logger.info({ signal }, "Shutting down");
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
