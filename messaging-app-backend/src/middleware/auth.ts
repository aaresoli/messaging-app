import type { NextFunction, Request, Response } from "express";
import { ACCESS_COOKIE, verifyAccessToken } from "../auth/tokens.js";
import { AppError } from "../errors.js";
import { getUserById } from "../services/auth.service.js";

export const readAccessToken = (req: Request) => {
  const cookieToken = req.cookies?.[ACCESS_COOKIE];
  const authHeader = req.header("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice("Bearer ".length) : null;
  return cookieToken ?? bearerToken;
};

export const requireAuth = async (req: Request, _res: Response, next: NextFunction) => {
  const token = readAccessToken(req);
  if (!token) return next(new AppError(401, "Authentication required", "AUTH_REQUIRED"));

  const user = verifyAccessToken(token);
  // The token outlives a deleted account. This is almost always answered from memory.
  await getUserById(user.id);
  req.user = user;
  next();
};

export const getCurrentUser = (req: Request) => {
  if (!req.user) throw new AppError(401, "Authentication required", "AUTH_REQUIRED");
  return req.user;
};
