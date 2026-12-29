import type { Request } from "express";
import rateLimit, { ipKeyGenerator, type RateLimitExceededEventHandler } from "express-rate-limit";
import { REFRESH_COOKIE, verifyAccessToken, verifyRefreshToken } from "../auth/tokens.js";
import { env } from "../config/env.js";
import { readAccessToken } from "./auth.js";

const isTest = env.NODE_ENV === "test";

/** About five requests a second: opening a chat takes one or two, sending goes over the socket. */
const REQUESTS_PER_MINUTE = isTest ? 1000 : 300;
const AUTH_ATTEMPTS = isTest ? 1000 : 20;
const AUTH_WINDOW_MS = 15 * 60 * 1000;

const signedInUserId = (req: Request) => {
  for (const [token, verify] of [
    [readAccessToken(req), verifyAccessToken],
    [req.cookies?.[REFRESH_COOKIE], verifyRefreshToken],
  ] as const) {
    if (!token) continue;
    try {
      return verify(token).id;
    } catch {
      // Not signed in with this one.
    }
  }
  return null;
};

const handler: RateLimitExceededEventHandler = (req, res, _next, options) => {
  const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
  const waitMs = resetTime ? resetTime.getTime() - Date.now() : options.windowMs;
  res.setHeader("Retry-After", String(Math.max(1, Math.ceil(waitMs / 1000))));
  res.status(options.statusCode).json(options.message);
};

const shared = { standardHeaders: false, legacyHeaders: false, handler } as const;

const authMessage = {
  message: "Too many authentication attempts, please try again later",
  code: "AUTH_RATE_LIMITED",
};

/** Signed-in people are counted one by one, so an office sharing an address does not share a limit. */
export const createRequestLimiter = () =>
  rateLimit({
    ...shared,
    windowMs: 60 * 1000,
    limit: REQUESTS_PER_MINUTE,
    keyGenerator: (req) => {
      const userId = signedInUserId(req);
      return userId ? `user:${userId}` : ipKeyGenerator(req.ip ?? "");
    },
    message: { message: "Too many requests, please try again shortly", code: "RATE_LIMITED" },
  });

/** Counts wrong passwords per address. People who sign in correctly do not use up the limit. */
export const createLoginLimiter = () =>
  rateLimit({
    ...shared,
    windowMs: AUTH_WINDOW_MS,
    limit: AUTH_ATTEMPTS,
    skipSuccessfulRequests: true,
    message: authMessage,
  });

export const createRegisterLimiter = () =>
  rateLimit({ ...shared, windowMs: AUTH_WINDOW_MS, limit: AUTH_ATTEMPTS, message: authMessage });
