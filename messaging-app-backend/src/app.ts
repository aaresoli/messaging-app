import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { ensureCsrfCookie, csrfProtection } from "./auth/csrf.js";
import { allowedOrigins, env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { prisma } from "./db/prisma.js";
import { errorHandler, notFoundHandler } from "./errors.js";
import { compressJsonMiddleware } from "./middleware/compress.js";
import {
  createLoginLimiter,
  createRegisterLimiter,
  createRequestLimiter,
} from "./middleware/rateLimit.js";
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
      // On. If a browser ever shows a response as a page, it can load and run nothing, nor be framed.
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { "default-src": ["'none'"], "frame-ancestors": ["'none'"] },
      },
      // On. Other sites cannot pull answers in as images or scripts. The app itself uses CORS.
      crossOriginResourcePolicy: { policy: "same-origin" },
      // On in production. Browsers never fall back to plain HTTP.
      strictTransportSecurity: env.NODE_ENV === "production" ? undefined : false,
      // On. Browsers must not guess another content type, which could turn JSON into a script.
      xContentTypeOptions: true,
      // Off: frame-ancestors above already covers it.
      xFrameOptions: false,
      // Off: these only affect a page that opens windows, follows links or loads other sites.
      crossOriginOpenerPolicy: false,
      originAgentCluster: false,
      referrerPolicy: false,
      xDnsPrefetchControl: false,
      // Off: only for Internet Explorer, Flash and browser filters that no longer exist.
      xDownloadOptions: false,
      xPermittedCrossDomainPolicies: false,
      xXssProtection: false,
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

  app.use(createRequestLimiter());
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

  app.use("/api/auth/login", createLoginLimiter());
  app.use("/api/auth/register", createRegisterLimiter());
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
