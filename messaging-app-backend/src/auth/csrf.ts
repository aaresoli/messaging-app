import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env.js";
import { AppError } from "../errors.js";
import { setCompactCookie } from "./tokens.js";

export const CSRF_COOKIE = "mc";
export const CSRF_COOKIE_PATH = "/api";
export const CSRF_HEADER = "x-csrf-token";

const sign = (value: string) =>
  crypto
    .createHmac("sha256", env.CSRF_SECRET)
    .update(value)
    .digest()
    .subarray(0, 16)
    .toString("base64url");

const createToken = () => {
  const nonce = crypto.randomBytes(16).toString("base64url");
  return `${nonce}.${sign(nonce)}`;
};

export const isValidCsrfToken = (token: string | undefined) => {
  // cookie-parser turns a cookie that starts with "j:" into an object.
  if (!token || typeof token !== "string") return false;
  const [nonce, signature] = token.split(".");
  if (!nonce || !signature) return false;
  const expected = Buffer.from(sign(nonce));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
};

export const setCsrfCookie = (res: Response) => {
  const token = createToken();
  setCompactCookie(res, CSRF_COOKIE, token, {
    httpOnly: false,
    secure: env.NODE_ENV === "production",
    sameSite: env.NODE_ENV === "production" ? "none" : "lax",
    path: CSRF_COOKIE_PATH,
    maxAge: 24 * 60 * 60,
  });
  return token;
};

export const ensureCsrfCookie = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (!isValidCsrfToken(req.cookies?.[CSRF_COOKIE])) {
    const token = setCsrfCookie(res);
    if (!req.cookies) req.cookies = {};
    req.cookies[CSRF_COOKIE] = token;
  }
  next();
};

export const csrfProtection = (
  req: Request,
  _res: Response,
  next: NextFunction,
) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();

  const cookieToken = req.cookies?.[CSRF_COOKIE];
  const headerToken = req.header(CSRF_HEADER);
  if (!isValidCsrfToken(cookieToken) || cookieToken !== headerToken) {
    return next(new AppError(403, "Invalid CSRF token", "INVALID_CSRF"));
  }

  next();
};
