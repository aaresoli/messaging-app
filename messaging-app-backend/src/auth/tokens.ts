import type { Response } from "express";
import jwt from "jsonwebtoken";
import { cookieOptions, env } from "../config/env.js";
import { AppError } from "../errors.js";

export const ACCESS_COOKIE = "messaging_access";
export const REFRESH_COOKIE = "messaging_refresh";

export type AuthUser = {
  id: string;
  email: string;
};

type TokenPayload = {
  sub: string;
  email: string;
  typ: "access" | "refresh";
};

const signToken = (payload: TokenPayload, secret: string, expiresIn: jwt.SignOptions["expiresIn"]) =>
  jwt.sign(payload, secret, { expiresIn, issuer: "messaging-app" });

export const createAccessToken = (user: AuthUser) =>
  signToken({ sub: user.id, email: user.email, typ: "access" }, env.JWT_ACCESS_SECRET, "15m");

export const createRefreshToken = (user: AuthUser) =>
  signToken({ sub: user.id, email: user.email, typ: "refresh" }, env.JWT_REFRESH_SECRET, "7d");

const verifyToken = (token: string, secret: string, type: "access" | "refresh") => {
  try {
    const decoded = jwt.verify(token, secret, { issuer: "messaging-app" }) as TokenPayload;
    if (decoded.typ !== type) throw new AppError(401, "Invalid token type", "INVALID_TOKEN");
    return { id: decoded.sub, email: decoded.email };
  } catch {
    throw new AppError(401, "Invalid or expired session", "INVALID_TOKEN");
  }
};

export const verifyAccessToken = (token: string) => verifyToken(token, env.JWT_ACCESS_SECRET, "access");
export const verifyRefreshToken = (token: string) =>
  verifyToken(token, env.JWT_REFRESH_SECRET, "refresh");

export const setAuthCookies = (res: Response, user: AuthUser) => {
  res.cookie(ACCESS_COOKIE, createAccessToken(user), {
    ...cookieOptions,
    maxAge: 15 * 60 * 1000
  });
  res.cookie(REFRESH_COOKIE, createRefreshToken(user), {
    ...cookieOptions,
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
};

export const clearAuthCookies = (res: Response) => {
  res.clearCookie(ACCESS_COOKIE, cookieOptions);
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
};
