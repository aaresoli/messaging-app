import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { ZodError } from "zod";
import { logger } from "./config/logger.js";

export class AppError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, message: string, code = "APP_ERROR") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const notFoundHandler = (_req: Request, _res: Response, next: NextFunction) => {
  next(new AppError(404, "Route not found", "NOT_FOUND"));
};

export const errorHandler = (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) {
    return res.status(400).json({
      message: "Invalid request",
      code: "VALIDATION_ERROR",
      issues: err.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message
      }))
    });
  }

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({ message: err.message, code: err.code });
  }

  if (err instanceof multer.MulterError) {
    const tooLarge = err.code === "LIMIT_FILE_SIZE";
    return res.status(tooLarge ? 413 : 400).json({
      message: tooLarge ? "The file is too large" : "Invalid upload",
      code: tooLarge ? "FILE_TOO_LARGE" : "INVALID_UPLOAD"
    });
  }

  // A body that cannot be read (broken JSON, too large) is the sender's mistake, not a server error.
  const status = (err as { expose?: boolean; status?: number } | null)?.status;
  if ((err as { expose?: boolean } | null)?.expose === true && status && status >= 400 && status < 500) {
    return res.status(status).json({ message: "Invalid request body", code: "INVALID_BODY" });
  }

  logger.error({ err }, "Unhandled request error");
  return res.status(500).json({ message: "Internal server error", code: "INTERNAL_ERROR" });
};
