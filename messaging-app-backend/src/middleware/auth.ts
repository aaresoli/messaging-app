import type { NextFunction, Request, Response } from "express";
import { ACCESS_COOKIE, verifyAccessToken } from "../auth/tokens.js";
import { AppError } from "../errors.js";

export const requireAuth = (req: Request, _res: Response, next: NextFunction) => {
  const cookieToken = req.cookies?.[ACCESS_COOKIE];
  const authHeader = req.header("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice("Bearer ".length) : null;
  const token = cookieToken ?? bearerToken;

  if (!token) return next(new AppError(401, "Authentication required", "AUTH_REQUIRED"));

  req.user = verifyAccessToken(token);
  next();
};

export const getCurrentUser = (req: Request) => {
  if (!req.user) throw new AppError(401, "Authentication required", "AUTH_REQUIRED");
  return req.user;
};
