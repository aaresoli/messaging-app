import "dotenv/config";
import { z } from "zod";

const DEFAULT_DATABASE_URL =
  "postgresql://postgres:postgres@localhost:5432/messaging_app?schema=public";
const DEFAULT_CLIENT_URL = "http://localhost:5173";

const devSecret = (name: string) =>
  `dev-${name.toLowerCase().replaceAll("_", "-")}-change-me`;

const requiredUrl = (name: string, fallback: string, isProduction: boolean) =>
  z
    .string()
    .optional()
    .transform((value, context) => {
      const resolved = value || (!isProduction ? fallback : "");
      if (!resolved) {
        context.addIssue({
          code: "custom",
          message: `${name} is required in production`,
        });
        return "";
      }

      const parsed = z.string().url().safeParse(resolved);
      if (!parsed.success) {
        context.addIssue({
          code: "custom",
          message: `${name} must be a valid URL`,
        });
        return "";
      }

      return resolved;
    });

const requiredSecret = (name: string, isProduction: boolean) =>
  z
    .string()
    .optional()
    .transform((value, context) => {
      const fallback = devSecret(name);
      const resolved = value || (!isProduction ? fallback : "");
      const minimumLength = isProduction ? 32 : 8;

      if (!resolved) {
        context.addIssue({
          code: "custom",
          message: `${name} is required in production`,
        });
        return "";
      }

      if (resolved.length < minimumLength) {
        context.addIssue({
          code: "custom",
          message: `${name} must be at least ${minimumLength} characters`,
        });
      }

      if (
        isProduction &&
        (resolved === fallback ||
          resolved.startsWith("dev-") ||
          resolved.includes("replace-with"))
      ) {
        context.addIssue({
          code: "custom",
          message: `${name} must be set to a real production secret`,
        });
      }

      return resolved;
    });

const buildEnvSchema = (source: NodeJS.ProcessEnv) => {
  const isProduction = source.NODE_ENV === "production";

  return z.object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: requiredUrl(
      "DATABASE_URL",
      DEFAULT_DATABASE_URL,
      isProduction,
    ),
    CLIENT_URL: requiredUrl("CLIENT_URL", DEFAULT_CLIENT_URL, isProduction),
    CORS_ORIGINS: z.string().optional(),
    JWT_ACCESS_SECRET: requiredSecret("JWT_ACCESS_SECRET", isProduction),
    JWT_REFRESH_SECRET: requiredSecret("JWT_REFRESH_SECRET", isProduction),
    COOKIE_SECRET: requiredSecret("COOKIE_SECRET", isProduction),
    CSRF_SECRET: requiredSecret("CSRF_SECRET", isProduction),
    CLOUDINARY_CLOUD_NAME: z.string().optional(),
    CLOUDINARY_API_KEY: z.string().optional(),
    CLOUDINARY_API_SECRET: z.string().optional(),
  });
};

export const parseEnv = (source: NodeJS.ProcessEnv = process.env) =>
  buildEnvSchema(source).parse(source);

export const env = parseEnv(process.env);

export const allowedOrigins = Array.from(
  new Set(
    [
      env.CLIENT_URL,
      ...(env.CORS_ORIGINS?.split(",").map((origin) => origin.trim()) ?? []),
    ].filter(Boolean),
  ),
);

export const cookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: env.NODE_ENV === "production" ? "none" : "lax",
  path: "/",
} as const;
