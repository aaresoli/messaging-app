import type { Response } from "express";
import jwt from "jsonwebtoken";
import { cookieOptions, env } from "../config/env.js";
import { AppError } from "../errors.js";

export const ACCESS_COOKIE = "messaging_access";
export const REFRESH_COOKIE = "messaging_refresh";
export const REFRESH_COOKIE_PATH = "/api/auth";

export type AuthUser = {
  id: string;
  email: string;
};

type CompactTokenPayload = {
  sub: string;
  t: 0 | 1;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64_UUID_RE = /^[A-Za-z0-9_-]{22}$/;
const TOKEN_ISSUER = "m";

const encodeSub = (id: string): string => {
  if (!UUID_RE.test(id)) return id;
  return Buffer.from(id.replace(/-/g, ""), "hex").toString("base64url");
};

const decodeSub = (sub: string): string => {
  if (!B64_UUID_RE.test(sub)) return sub;
  const hex = Buffer.from(sub, "base64url").toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const signToken = (
  payload: CompactTokenPayload,
  secret: string,
  expiresIn: jwt.SignOptions["expiresIn"],
) => jwt.sign(payload, secret, { expiresIn, issuer: TOKEN_ISSUER });

export const createAccessToken = (user: AuthUser) =>
  signToken({ sub: encodeSub(user.id), t: 0 }, env.JWT_ACCESS_SECRET, "15m");

export const createRefreshToken = (user: AuthUser) =>
  signToken({ sub: encodeSub(user.id), t: 1 }, env.JWT_REFRESH_SECRET, "7d");

const verifyToken = (token: string, secret: string, type: "access" | "refresh"): AuthUser => {
  try {
    const decoded = jwt.verify(token, secret, { issuer: TOKEN_ISSUER }) as CompactTokenPayload;
    const expectedType = type === "access" ? 0 : 1;
    if (decoded.t !== expectedType) throw new AppError(401, "Invalid token type", "INVALID_TOKEN");
    return { id: decodeSub(decoded.sub), email: "" };
  } catch {
    throw new AppError(401, "Invalid or expired session", "INVALID_TOKEN");
  }
};

export const verifyAccessToken = (token: string) => verifyToken(token, env.JWT_ACCESS_SECRET, "access");
export const verifyRefreshToken = (token: string) =>
  verifyToken(token, env.JWT_REFRESH_SECRET, "refresh");

const refreshCookieOptions = {
  ...cookieOptions,
  path: REFRESH_COOKIE_PATH,
} as const;

export const setAuthCookies = (res: Response, user: AuthUser) => {
  res.cookie(ACCESS_COOKIE, createAccessToken(user), {
    ...cookieOptions,
    maxAge: 15 * 60 * 1000,
  });
  res.cookie(REFRESH_COOKIE, createRefreshToken(user), {
    ...refreshCookieOptions,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
};

export const clearAuthCookies = (res: Response) => {
  res.clearCookie(ACCESS_COOKIE, cookieOptions);
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions);
};
