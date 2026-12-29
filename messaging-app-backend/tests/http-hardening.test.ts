import http from "node:http";
import type net from "node:net";
import { performance } from "node:perf_hooks";
import zlib from "node:zlib";
import type { Request, Response } from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The real limits are only used outside test mode, so run this file as development.
const mocks = vi.hoisted(() => {
  process.env.NODE_ENV = "development";
  return { findUnique: vi.fn(), uploadBuffer: vi.fn() };
});

vi.mock("../src/db/prisma.js", () => ({
  prisma: {
    user: {
      findUnique: mocks.findUnique,
      findMany: vi.fn(async () => []),
      update: vi.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id })),
    },
  },
}));
vi.mock("../src/config/cloudinary.js", () => ({
  uploadBuffer: mocks.uploadBuffer,
  destroyAsset: vi.fn(),
}));
vi.mock("../src/config/logger.js", () => ({
  logger: { level: "silent", info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { createApp } from "../src/app.js";
import { hashPassword } from "../src/auth/password.js";
import {
  createAccessToken,
  createRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
} from "../src/auth/tokens.js";
import { sendCompressedBuffer } from "../src/middleware/compress.js";
import { detectImageType } from "../src/middleware/upload.js";
import { registerSchema } from "../src/schemas.js";
import { userProfileCache } from "../src/services/cache.js";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const GHOST = "99999999-9999-4999-8999-999999999999";

const accessFor = (id: string) => createAccessToken({ id, email: "" });
const refreshFor = (id: string) => createRefreshToken({ id, email: "" });
const inThePast = <T>(make: () => T) => {
  vi.useFakeTimers({ now: Date.now() - 8 * 24 * 60 * 60 * 1000, toFake: ["Date"] });
  try {
    return make();
  } finally {
    vi.useRealTimers();
  }
};

let server: http.Server;
let base: string;
let csrf: string;

const startApp = async () => {
  server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const res = await fetch(`${base}/api/auth/csrf`);
  csrf = ((await res.json()) as { csrfToken: string }).csrfToken;
};
const stopApp = () =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

const request = async (
  method: string,
  path: string,
  cookies: Record<string, string> = {},
  body?: object | string | FormData,
) => {
  const isForm = body instanceof FormData;
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      cookie: Object.entries({ mc: csrf, ...cookies })
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join("; "),
      "x-csrf-token": csrf,
      ...(body && !isForm ? { "content-type": "application/json" } : {}),
    },
    body: isForm || typeof body === "string" || !body ? (body as FormData) : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
};

beforeAll(async () => {
  const known = { ...(await hashPassword("pass123")) };
  mocks.findUnique.mockImplementation(async ({ where }: { where: { id?: string; email?: string } }) => {
    if (where.id === GHOST || where.email === "nobody@example.com") return null;
    return {
      id: where.id ?? ALICE,
      firstName: "Alice",
      lastName: "Test",
      email: where.email ?? "alice@example.com",
      isOnline: true,
      lastSeen: new Date(0),
      passwordHash: known.hash,
      passwordAlgorithm: known.algorithm,
    };
  });
});

describe("HTTP hardening", () => {
  beforeEach(async () => {
    if (server?.listening) await stopApp();
    userProfileCache.clear();
    mocks.uploadBuffer.mockReset();
    mocks.uploadBuffer.mockResolvedValue({ url: "https://cdn.example.com/a", publicId: "a" });
    await startApp();
  });
  afterAll(stopApp);

  it("answers 401 on every route when the account no longer exists", async () => {
    const cookies = { ma: accessFor(GHOST) };
    for (const [method, path, body] of [
      ["GET", "/api/auth/me"],
      ["GET", "/api/users"],
      ["GET", "/api/chats"],
      ["PATCH", "/api/users/me/about", { about: "x" }],
      ["POST", "/api/chats/direct", { otherUserId: ALICE }],
    ] as const) {
      expect((await request(method, path, cookies, body)).status, path).toBe(401);
    }
    expect((await request("POST", "/api/auth/refresh", { mr: refreshFor(GHOST) })).status).toBe(401);
  });

  it("answers 401 to expired, tampered and malformed tokens", async () => {
    const oldAccess = inThePast(() => accessFor(ALICE));
    const oldRefresh = inThePast(() => refreshFor(ALICE));
    const good = accessFor(ALICE);
    for (const ma of [oldAccess, `${good.slice(0, -2)}__`, 'j:{"a":1}', "x", "~.", "..."]) {
      expect((await request("GET", "/api/auth/me", { ma })).status, ma).toBe(401);
    }
    for (const mr of [oldRefresh, `${refreshFor(ALICE).slice(0, -2)}__`, 'j:{"a":1}', good]) {
      expect((await request("POST", "/api/auth/refresh", { mr })).status, mr).toBe(401);
    }
    expect((await request("GET", "/api/auth/csrf", { mc: 'j:{"a":1}' })).status).toBe(200);
  });

  it("keeps the browser's session when a sign-in is renewed", async () => {
    const mr = createRefreshToken({ id: ALICE, email: "" }, "browser1");
    const res = await request("POST", "/api/auth/refresh", { mr });
    const cookies = res.headers.getSetCookie();
    const value = (name: string) =>
      cookies.find((c) => c.startsWith(`${name}=`))!.slice(name.length + 1).split(";")[0];
    expect(verifyAccessToken(value("ma"))).toMatchObject({ id: ALICE, sessionId: "browser1" });
    expect(verifyRefreshToken(value("mr"))).toMatchObject({ id: ALICE, sessionId: "browser1" });
    // Tokens handed out before sessions existed still work.
    expect(verifyAccessToken(accessFor(ALICE))).toMatchObject({ id: ALICE, sessionId: undefined });
  });

  it("counts requests per user, not per address", async () => {
    const alice = { ma: accessFor(ALICE) };
    let answered = 0;
    for (let batch = 0; batch < 13; batch++) {
      const results = await Promise.all(
        Array.from({ length: 25 }, () => request("GET", "/api/auth/me", alice)),
      );
      answered += results.filter((r) => r.status === 200).length;
    }
    expect(answered).toBe(300);
    const refused = await request("GET", "/api/auth/me", alice);
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: "RATE_LIMITED" });
    expect(Number(refused.headers.get("retry-after"))).toBeLessThanOrEqual(60);
    // Same address, other people.
    expect((await request("GET", "/api/auth/me", { ma: accessFor(BOB) })).status).toBe(200);
    expect((await request("GET", "/api/auth/csrf")).status).toBe(200);
  });

  it("limits wrong passwords, but not correct ones or renewals", async () => {
    const login = (password: string) =>
      request("POST", "/api/auth/login", {}, { email: "alice@example.com", password });
    for (let i = 0; i < 22; i++) {
      expect((await request("POST", "/api/auth/refresh", { mr: refreshFor(ALICE) })).status).toBe(200);
    }
    expect((await login("pass123")).status).toBe(200);
    const wrong = await Promise.all(Array.from({ length: 20 }, () => login("wrong")));
    expect(wrong.every((r) => r.status === 401)).toBe(true);
    const refused = await login("wrong");
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: "AUTH_RATE_LIMITED" });
  });

  it("limits registrations, also invalid ones", async () => {
    const register = () => request("POST", "/api/auth/register", {}, { email: "x" });
    for (let i = 0; i < 20; i++) expect((await register()).status).toBe(400);
    expect((await register()).status).toBe(429);
  });

  it("does not reveal through time or wording whether an email is registered", async () => {
    const attempt = async (email: string) => {
      const start = performance.now();
      const res = await request("POST", "/api/auth/login", {}, { email, password: "wrong" });
      return { ms: performance.now() - start, answer: [res.status, res.body] };
    };
    const known = [];
    const unknown = [];
    for (let i = 0; i < 7; i++) {
      known.push(await attempt("alice@example.com"));
      unknown.push(await attempt("nobody@example.com"));
    }
    expect(unknown[0].answer).toEqual(known[0].answer);
    const median = (list: { ms: number }[]) => list.map((r) => r.ms).sort((a, b) => a - b)[3];
    // Without the decoy check an unknown email answers about 25 times faster.
    expect(median(unknown)).toBeGreaterThan(median(known) / 3);
  });

  it("asks 8 characters of new passwords only", async () => {
    const input = { firstName: "A", lastName: "B", email: "a@example.com" };
    expect(registerSchema.safeParse({ ...input, password: "1234567" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...input, password: "12345678" }).success).toBe(true);
    const demo = { email: "user1@example.com", password: "pass123" };
    expect((await request("POST", "/api/auth/login", {}, demo)).status).toBe(200);
  });

  it("stores the type found in the file and refuses anything but real images", async () => {
    const upload = (content: Uint8Array | string, type: string) => {
      const form = new FormData();
      form.append("avatar", new Blob([content as BlobPart], { type }), "file");
      return request("POST", "/api/users/me/avatar", { ma: accessFor(ALICE) }, form);
    };
    const jpeg = Buffer.from("ffd8ffe000104a464946", "hex");
    expect((await upload(jpeg, "image/png")).status).toBe(200);
    expect(mocks.uploadBuffer.mock.calls[0][0].mimetype).toBe("image/jpeg");

    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>';
    for (const [content, type] of [
      [svg, "image/svg+xml"],
      [svg, "image/png"],
      ["<!doctype html>", "image/jpeg"],
      [jpeg, "text/plain"],
    ] as const) {
      const res = await upload(content, type);
      expect(res.status, type).toBe(400);
      expect(res.body.code).toBe("INVALID_FILE_TYPE");
    }
    expect((await upload(new Uint8Array(5 * 1024 * 1024 + 1), "image/png")).status).toBe(413);
    expect(mocks.uploadBuffer).toHaveBeenCalledTimes(1);
  });

  it("answers 400 to a body that is not JSON", async () => {
    const res = await request("PATCH", "/api/users/me/about", { ma: accessFor(ALICE) }, "{bad");
    expect(res.status).toBe(400);
  });

  it("sends the headers that matter for an API", async () => {
    const { headers } = await request("GET", "/api/auth/csrf");
    expect(headers.get("content-security-policy")).toBe("default-src 'none';frame-ancestors 'none'");
    expect(headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("x-powered-by")).toBeNull();
  });
});

describe("detectImageType", () => {
  const box = (brands: string[]) => {
    const file = Buffer.alloc(16 + brands.slice(1).length * 4 + 32);
    file.writeUInt32BE(file.length - 32, 0);
    file.write("ftyp", 4, "latin1");
    file.write(brands[0], 8, "latin1");
    brands.slice(1).forEach((brand, i) => file.write(brand, 16 + i * 4, "latin1"));
    return file;
  };

  it("knows the five allowed types by their leading bytes", () => {
    expect(detectImageType(Buffer.from("ffd8ffdb", "hex"))).toBe("image/jpeg");
    expect(detectImageType(Buffer.from("89504e470d0a1a0a00", "hex"))).toBe("image/png");
    expect(detectImageType(Buffer.from("GIF89a..."))).toBe("image/gif");
    expect(detectImageType(Buffer.from("RIFF\x10\0\0\0WEBPVP8 ", "latin1"))).toBe("image/webp");
    expect(detectImageType(box(["avif", "mif1"]))).toBe("image/avif");
    expect(detectImageType(box(["mif1", "miaf", "avif"]))).toBe("image/avif");
  });

  it("refuses lookalikes and empty files", () => {
    expect(detectImageType(box(["heic", "mif1"]))).toBeNull();
    expect(detectImageType(Buffer.from("RIFF\x10\0\0\0WAVEfmt ", "latin1"))).toBeNull();
    expect(detectImageType(Buffer.from("GIF"))).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe("compression", () => {
  const run = (size: number, encoding: string) => {
    const raw = Buffer.from("messages and more messages ".repeat(Math.ceil(size / 27))).subarray(0, size);
    const headers = new Map<string, unknown>();
    let finish: (body: Buffer) => void = () => undefined;
    const body = new Promise<Buffer>((resolve) => (finish = resolve));
    let ended = false;
    const res = {
      statusCode: 200,
      setHeader: (name: string, value: unknown) => headers.set(name, value),
      getHeader: (name: string) => headers.get(name),
      end: (chunk: Buffer) => {
        ended = true;
        finish(chunk);
      },
    } as unknown as Response;
    const req = { method: "GET", headers: { "accept-encoding": encoding } } as unknown as Request;
    sendCompressedBuffer(req, res, raw, "application/json");
    return { raw, headers, body, endedAtOnce: ended };
  };

  it("leaves the main thread for large answers only", async () => {
    expect(run(20_000, "br").endedAtOnce).toBe(true);
    for (const [encoding, decompress] of [
      ["br", zlib.brotliDecompressSync],
      ["gzip", zlib.gunzipSync],
      ["deflate", zlib.inflateSync],
    ] as const) {
      const large = run(300_000, encoding);
      expect(large.endedAtOnce, encoding).toBe(false);
      expect(decompress(await large.body).equals(large.raw)).toBe(true);
      expect(large.headers.get("Content-Encoding")).toBe(encoding);
    }
  });
});
