import crypto from "node:crypto";
import { serialize as serializeCookie, type SerializeOptions } from "cookie";
import type { Response } from "express";
import { cookieOptions, env } from "../config/env.js";
import { AppError } from "../errors.js";

export const ACCESS_COOKIE = "ma";
export const REFRESH_COOKIE = "mr";
export const REFRESH_COOKIE_PATH = "/api/auth";

export type AuthUser = {
  id: string;
  email: string;
};

/** What a token says: who, which browser, and until when. */
export type Session = AuthUser & {
  sessionId?: string;
  expiresAtMs: number;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64_UUID_RE = /^[A-Za-z0-9_-]{22}$/;
const EXP36_RE = /^[0-9a-z]{7}$/;

export const ACCESS_TTL_SEC = 15 * 60;
const REFRESH_TTL_SEC = 7 * 24 * 60 * 60;

const encodeSub = (id: string): string => {
  if (!UUID_RE.test(id)) return id;
  return Buffer.from(id.replace(/-/g, ""), "hex").toString("base64url");
};

const decodeSub = (sub: string): string => {
  if (!B64_UUID_RE.test(sub)) return sub;
  const hex = Buffer.from(sub, "base64url").toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** Marks one signed-in browser. It stays the same when the sign-in is renewed. */
export const createSessionId = () => crypto.randomBytes(6).toString("base64url");

const signTokenBody = (body: string, secret: string, typeTag: "a" | "r"): string =>
  crypto
    .createHmac("sha256", secret)
    .update(`${typeTag}:${body}`)
    .digest()
    .subarray(0, 16)
    .toString("base64url");

const createCompactToken = (
  user: AuthUser,
  secret: string,
  ttlSec: number,
  typeTag: "a" | "r",
  sessionId?: string,
): string => {
  const expSec = Math.floor(Date.now() / 1000) + ttlSec;
  const exp36 = expSec.toString(36).padStart(7, "0");
  const body = `${encodeSub(user.id)}${sessionId ? `~${sessionId}` : ""}${exp36}`;
  return `${body}.${signTokenBody(body, secret, typeTag)}`;
};

export const createAccessToken = (user: AuthUser, sessionId?: string) =>
  createCompactToken(user, env.JWT_ACCESS_SECRET, ACCESS_TTL_SEC, "a", sessionId);

export const createRefreshToken = (user: AuthUser, sessionId?: string) =>
  createCompactToken(user, env.JWT_REFRESH_SECRET, REFRESH_TTL_SEC, "r", sessionId);

const verifyToken = (token: string, secret: string, type: "access" | "refresh"): Session => {
  // cookie-parser turns a cookie that starts with "j:" into an object.
  if (typeof token !== "string") {
    throw new AppError(401, "Invalid or expired session", "INVALID_TOKEN");
  }
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 7 || token.indexOf(".", dotIdx + 1) !== -1) {
    throw new AppError(401, "Invalid or expired session", "INVALID_TOKEN");
  }
  const body = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const typeTag = type === "access" ? "a" : "r";

  const expected = Buffer.from(signTokenBody(body, secret, typeTag), "utf8");
  const actual = Buffer.from(sig, "utf8");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new AppError(401, "Invalid or expired session", "INVALID_TOKEN");
  }

  const exp36 = body.slice(-7);
  if (!EXP36_RE.test(exp36)) {
    throw new AppError(401, "Invalid or expired session", "INVALID_TOKEN");
  }
  const expSec = parseInt(exp36, 36);
  if (!Number.isFinite(expSec) || Math.floor(Date.now() / 1000) >= expSec) {
    throw new AppError(401, "Invalid or expired session", "INVALID_TOKEN");
  }

  const [sub, sessionId] = body.slice(0, -7).split("~");
  return { id: decodeSub(sub), email: "", sessionId, expiresAtMs: expSec * 1000 };
};

export const verifyAccessToken = (token: string) =>
  verifyToken(token, env.JWT_ACCESS_SECRET, "access");
export const verifyRefreshToken = (token: string) =>
  verifyToken(token, env.JWT_REFRESH_SECRET, "refresh");

const appendSetCookie = (res: Response, serialized: string) => {
  const existing = res.getHeader("Set-Cookie");
  if (!existing) {
    res.setHeader("Set-Cookie", serialized);
    return;
  }
  const list = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  list.push(serialized);
  res.setHeader("Set-Cookie", list);
};

export const setCompactCookie = (
  res: Response,
  name: string,
  value: string,
  options: SerializeOptions,
) => {
  appendSetCookie(res, serializeCookie(name, value, options));
};

export const setAuthCookies = (
  res: Response,
  user: AuthUser,
  sessionId = createSessionId(),
) => {
  setCompactCookie(res, ACCESS_COOKIE, createAccessToken(user, sessionId), {
    ...cookieOptions,
    maxAge: ACCESS_TTL_SEC,
  });
  setCompactCookie(res, REFRESH_COOKIE, createRefreshToken(user, sessionId), {
    ...cookieOptions,
    path: REFRESH_COOKIE_PATH,
    maxAge: REFRESH_TTL_SEC,
  });
};

export const clearAuthCookies = (res: Response) => {
  setCompactCookie(res, ACCESS_COOKIE, "", {
    ...cookieOptions,
    maxAge: 0,
  });
  setCompactCookie(res, REFRESH_COOKIE, "", {
    ...cookieOptions,
    path: REFRESH_COOKIE_PATH,
    maxAge: 0,
  });
};
