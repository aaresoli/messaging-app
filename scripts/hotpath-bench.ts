/**
 * Where does the time go when sending a message and when loading a chat's messages?
 *
 *   DATABASE_URL=postgresql://... npx tsx scripts/hotpath-bench.ts
 *
 * Takes about 45 seconds. Runs the real server (HTTP, Socket.IO, Postgres) in its own process, so that
 * its CPU time is not mixed up with that of the test clients. It adds its own users and chats to the
 * database and removes them afterwards. The database needs the migrations.
 *
 * With one request at a time, latency = CPU time in the server + waiting. A faster language can only
 * shorten the first part, so "server CPU / latency" is the most it could ever take off. This includes the
 * Postgres driver, garbage collection and the kernel's network work, part of which any language needs.
 */
import { fork } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

process.env.NODE_ENV = "test"; // Relaxes the HTTP rate limit and silences the log.
process.env.LOG_LEVEL = "silent";

const ROUNDS = 3;
const WARMUP = 1500; // Fewer leaves the first round visibly slower.
const SAMPLES = 400;
const PAIRS = 20;
const THROUGHPUT_MS = 6_000;

type ServerStats = { cpuMs: number; wallMs: number; dbMs: number[]; brotliMs: number };

const runServer = async () => {
  const [{ createApp }, { attachSocketServer }, { pool }, { SOCKET_LIMITS }] = await Promise.all([
    import("../messaging-app-backend/src/app.js"),
    import("../messaging-app-backend/src/realtime/socket.js"),
    import("../messaging-app-backend/src/db/prisma.js"),
    import("../messaging-app-backend/src/realtime/socketLimits.js"),
  ]);
  for (const limit of Object.values(SOCKET_LIMITS)) limit.burst = limit.perSecond = Infinity;

  let dbMs: number[] = [];
  const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
  (pool as { query: unknown }).query = async (...args: unknown[]) => {
    const start = performance.now();
    try {
      return await query(...args);
    } finally {
      dbMs.push(performance.now() - start);
    }
  };

  let brotliMs = 0;
  const compress = zlib.brotliCompressSync;
  zlib.brotliCompressSync = ((...args: Parameters<typeof compress>) => {
    const start = performance.now();
    const result = compress(...args);
    brotliMs += performance.now() - start;
    return result;
  }) as typeof compress;

  const server = http.createServer(createApp());
  attachSocketServer(server);
  let cpu = process.cpuUsage();
  let since = performance.now();
  process.on("message", (message) => {
    if (message === "start") {
      dbMs = [];
      brotliMs = 0;
      cpu = process.cpuUsage();
      since = performance.now();
      process.send!({});
    } else {
      const used = process.cpuUsage(cpu);
      const stats: ServerStats = {
        cpuMs: (used.user + used.system) / 1000,
        wallMs: performance.now() - since,
        dbMs,
        brotliMs,
      };
      process.send!(stats);
    }
  });
  process.on("disconnect", () => process.exit(0));
  server.listen(0, "127.0.0.1", () =>
    process.send!({ port: (server.address() as net.AddressInfo).port }),
  );
};

const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
};
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
const ms = (value: number) => value.toFixed(2);

const runClient = async () => {
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL");
  const [{ default: pg }, { io: connect }, { createAccessToken }, { hybridSocketParser }, wire] =
    await Promise.all([
      import("pg"),
      import("socket.io-client"),
      import("../messaging-app-backend/src/auth/tokens.js"),
      import("../messaging-app-backend/src/realtime/binaryParser.js"),
      import("../messaging-app-backend/src/realtime/socketWire.js"),
    ]);

  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const userIds = Array.from({ length: PAIRS * 2 }, () => crypto.randomUUID());
  const chatIds = Array.from({ length: PAIRS }, () => crypto.randomUUID());
  // The chat whose messages are loaded. Ten members take turns, below the per-user limit.
  const readChatId = crypto.randomUUID();
  const readers = userIds.slice(0, 10);

  const child = fork(fileURLToPath(import.meta.url), ["--server"]);
  const nextMessage = <T>() =>
    new Promise<T>((resolve, reject) => {
      const failed = () => reject(new Error("The server process stopped"));
      child.once("exit", failed);
      child.once("message", (message) => {
        child.off("exit", failed);
        resolve(message as T);
      });
    });
  const command = <T>(name: "start" | "stop") => {
    const answer = nextMessage<T>();
    child.send(name);
    return answer;
  };
  const sockets: { disconnect(): unknown }[] = [];
  const agent = new http.Agent({ keepAlive: true });

  try {
    const { port } = await nextMessage<{ port: number }>();
    await db.query(
      `INSERT INTO "User" (id, "firstName", "lastName", email, password, "updatedAt")
       SELECT id, 'Bench', 'User', 'hotpath-bench-' || id || '@example.com', '-', now()
       FROM unnest($1::text[]) AS id`,
      [userIds],
    );
    await db.query(
      `INSERT INTO "Chat" (id, "isGroup", "updatedAt") SELECT id, true, now() FROM unnest($1::text[]) AS id`,
      [[...chatIds, readChatId]],
    );
    const members = [
      ...userIds.map((userId, i) => [chatIds[i >> 1], userId]),
      ...readers.map((userId) => [readChatId, userId]),
    ];
    await db.query(
      `INSERT INTO "ChatMember" (id, "chatId", "userId")
       SELECT gen_random_uuid()::text, c, u FROM unnest($1::text[], $2::text[]) AS t(c, u)`,
      [members.map((m) => m[0]), members.map((m) => m[1])],
    );
    await db.query(
      `INSERT INTO "Message" (id, "chatId", "senderId", content, timestamp, "updatedAt")
       SELECT gen_random_uuid()::text, $1, ($2::text[])[1 + n % 10],
              repeat('Shall we meet at noon? ', 1 + n % 5) || n, now() - n * interval '1 minute', now()
       FROM generate_series(1, 2000) AS n`,
      [readChatId, readers],
    );
    await db.query(`ANALYZE "Message"`);

    const cookies = userIds.map((id) => `ma=${createAccessToken({ id, email: "" })}`);
    const clients = await Promise.all(
      userIds.map(async (_, i) => {
        const socket = connect(`http://127.0.0.1:${port}`, {
          transports: ["websocket"],
          forceNew: true,
          parser: hybridSocketParser,
          auth: { w: 3 },
          extraHeaders: { cookie: cookies[i] },
        });
        sockets.push(socket);
        await new Promise<void>((resolve, reject) => {
          socket.once("connect", resolve);
          socket.once("connect_error", reject);
        });
        const ack = (await socket.emitWithAck("cj", [wire.uuidToB64(chatIds[i >> 1])])) as unknown[];
        if (ack[0] !== 1) throw new Error("Could not join the chat");
        return { socket, alias: ack[1] as number };
      }),
    );

    let sent = 0;
    const send = async (pair: number) => {
      const { socket, alias } = clients[pair * 2];
      const start = performance.now();
      const ack = (await socket.emitWithAck("ms", [
        alias,
        `Shall we meet at noon? ${sent++}`,
        wire.uuidToB64(crypto.randomUUID()),
      ])) as unknown[];
      if (ack[0] !== 1) throw new Error(`Send refused: ${String(ack[1])}`);
      return performance.now() - start;
    };

    let loaded = 0;
    const load = () =>
      new Promise<number>((resolve, reject) => {
        const start = performance.now();
        const headers = {
          cookie: cookies[loaded++ % readers.length],
          "x-wire": "3",
          "accept-encoding": "br",
        };
        const url = `http://127.0.0.1:${port}/api/chats/${readChatId}/messages?limit=30&senders=0`;
        http
          .get(url, { agent, headers }, (res) => {
            res.resume();
            res.on("end", () =>
              res.statusCode === 200
                ? resolve(performance.now() - start)
                : reject(new Error(`Load answered ${res.statusCode}`)),
            );
          })
          .on("error", reject);
      });
    const rawQuery = async () => {
      const start = performance.now();
      await db.query("SELECT 1");
      return performance.now() - start;
    };
    const repeat = async (count: number, action: () => Promise<number>) => {
      const latencies: number[] = [];
      for (let i = 0; i < count; i++) latencies.push(await action());
      return latencies;
    };

    const version = (await db.query("SHOW server_version")).rows[0].server_version;
    const commit = (await db.query("SHOW synchronous_commit")).rows[0].synchronous_commit;
    console.log(
      `Node ${process.version}, ${os.cpus().length} cores, load ${os.loadavg()[0].toFixed(1)}, ` +
        `Postgres ${version} (synchronous_commit ${commit})`,
    );

    await repeat(WARMUP, () => send(0));
    await repeat(WARMUP, load);
    const floor = await repeat(SAMPLES, rawQuery);
    console.log(`Empty query (SELECT 1) from Node: p50 ${ms(quantile(floor, 0.5))} ms\n`);

    const shares: Record<string, number[]> = {};
    const rates: number[] = [];
    for (let round = 1; round <= ROUNDS; round++) {
      console.log(`Round ${round}`);
      for (const [name, action] of [
        ["send", () => send(0)],
        ["load", load],
      ] as const) {
        await command("start");
        const latencies = await repeat(SAMPLES, action);
        const stats = await command<ServerStats>("stop");
        const latency = mean(latencies);
        const cpu = stats.cpuMs / SAMPLES;
        const postgres = stats.dbMs.reduce((sum, v) => sum + v, 0) / SAMPLES;
        (shares[name] ??= []).push(cpu / latency);
        console.log(
          `  ${name}: latency p50 ${ms(quantile(latencies, 0.5))} p95 ${ms(quantile(latencies, 0.95))} ` +
            `mean ${ms(latency)} ms | Postgres round trip p50 ${ms(quantile(stats.dbMs, 0.5))} ` +
            `p95 ${ms(quantile(stats.dbMs, 0.95))} mean ${ms(postgres)} ms (${(stats.dbMs.length / SAMPLES).toFixed(1)} queries) | ` +
            `outside Postgres ${ms(latency - postgres)} ms wall | ` +
            `server CPU ${ms(cpu)} ms (${ms(stats.brotliMs / SAMPLES)} in Brotli, which is C already) = at most ${((cpu / latency) * 100).toFixed(0)}% of latency`,
        );
      }

      const latencies: number[] = [];
      await command("start");
      const clientCpu = process.cpuUsage();
      const start = performance.now();
      await Promise.all(
        chatIds.map(async (_, pair) => {
          while (performance.now() - start < THROUGHPUT_MS) latencies.push(await send(pair));
        }),
      );
      const seconds = (performance.now() - start) / 1000;
      const used = process.cpuUsage(clientCpu);
      const stats = await command<ServerStats>("stop");
      const rate = latencies.length / seconds;
      rates.push(rate);
      console.log(
        `  sustained, ${PAIRS} senders at once: ${rate.toFixed(0)} messages/s, ` +
          `p50 ${ms(quantile(latencies, 0.5))} p95 ${ms(quantile(latencies, 0.95))} ms | ` +
          `server CPU ${((stats.cpuMs / stats.wallMs) * 100).toFixed(0)}% of one core, ` +
          `${ms(stats.cpuMs / latencies.length)} ms per message | ` +
          `test clients ${((used.user + used.system) / 10_000 / seconds).toFixed(0)}% of one core`,
      );
    }

    console.log(
      `\nMedian of ${ROUNDS} rounds: a faster language could remove at most ` +
        Object.entries(shares)
          .map(([name, values]) => `${(quantile(values, 0.5) * 100).toFixed(0)}% of ${name} latency`)
          .join(" and ") +
        `; ${quantile(rates, 0.5).toFixed(0)} messages/s sustained.`,
    );
  } finally {
    for (const socket of sockets) socket.disconnect();
    agent.destroy();
    if (child.connected) child.disconnect();
    await db.query(`DELETE FROM "Message" WHERE "chatId" = ANY($1::text[])`, [[...chatIds, readChatId]]);
    await db.query(`DELETE FROM "Chat" WHERE id = ANY($1::text[])`, [[...chatIds, readChatId]]);
    await db.query(`DELETE FROM "User" WHERE id = ANY($1::text[])`, [userIds]);
    await db.end();
  }
};

(process.argv.includes("--server") ? runServer() : runClient()).catch((error) => {
  console.error(error);
  process.exit(1);
});
