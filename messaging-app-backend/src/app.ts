import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import rateLimit, { type RateLimitExceededEventHandler } from "express-rate-limit";
import helmet from "helmet";
import { ensureCsrfCookie, csrfProtection } from "./auth/csrf.js";
import { allowedOrigins, env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { prisma } from "./db/prisma.js";
import { errorHandler, notFoundHandler } from "./errors.js";
import { compressJsonMiddleware } from "./middleware/compress.js";
import { authRouter } from "./routes/auth.routes.js";
import { chatRouter } from "./routes/chat.routes.js";
import { groupRouter } from "./routes/group.routes.js";
import { messageActionsRouter } from "./routes/messageActions.routes.js";
import { searchRouter } from "./routes/search.routes.js";
import { userRouter } from "./routes/user.routes.js";

export const createApp = () => {
  const app = express();

  app.set("trust proxy", 1);
  app.set("etag", false);
  app.use(
    helmet({
      contentSecurityPolicy: false,
      xDnsPrefetchControl: false,
      xDownloadOptions: false,
      xPermittedCrossDomainPolicies: false,
      originAgentCluster: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
      referrerPolicy: false,
      xFrameOptions: false,
      xXssProtection: false,
      strictTransportSecurity: env.NODE_ENV === "production" ? undefined : false,
      xContentTypeOptions: true,
    }),
  );
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, false);
        if (allowedOrigins.includes(origin))
          return callback(null, true);
        callback(new Error("Not allowed by CORS"));
      },
      credentials: true,
      exposedHeaders: ["ETag"],
      maxAge: 86400,
    }),
  );
  app.use(compressJsonMiddleware);
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser(env.COOKIE_SECRET));

  if (env.NODE_ENV !== "test" && logger.level !== "silent") {
    app.use((req, res, next) => {
      const startedAt = Date.now();
      res.on("finish", () => {
        logger.info(
          {
            method: req.method,
            path: req.path,
            statusCode: res.statusCode,
            durationMs: Date.now() - startedAt,
          },
          "request",
        );
      });
      next();
    });
  }

  const rateLimitHandler: RateLimitExceededEventHandler = (
    _req,
    res,
    _next,
    options,
  ) => {
    res.setHeader("Retry-After", String(Math.ceil(options.windowMs / 1000)));
    res.status(options.statusCode).send(options.message);
  };

  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: env.NODE_ENV === "test" ? 1000 : 300,
      standardHeaders: false,
      legacyHeaders: false,
      handler: rateLimitHandler,
    }),
  );
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: env.NODE_ENV === "test" ? 1000 : 20,
    standardHeaders: false,
    legacyHeaders: false,
    message: {
      message: "Too many authentication attempts, please try again later",
      code: "AUTH_RATE_LIMITED",
    },
    handler: rateLimitHandler,
  });
  app.use(ensureCsrfCookie);
  app.use(csrfProtection);

  app.get("/api/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ ok: true, uptime: process.uptime(), db: "connected" });
    } catch (error) {
      logger.error({ error }, "Health check failed");
      res
        .status(503)
        .json({ ok: false, uptime: process.uptime(), db: "disconnected" });
    }
  });

  app.use("/api/auth/login", authLimiter);
  app.use("/api/auth/register", authLimiter);
  app.use("/api/auth/refresh", authLimiter);
  app.use("/api/auth", authRouter);
  app.use("/api", searchRouter);
  app.use("/api", chatRouter);
  app.use("/api", groupRouter);
  app.use("/api", messageActionsRouter);
  app.use("/api", userRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};
