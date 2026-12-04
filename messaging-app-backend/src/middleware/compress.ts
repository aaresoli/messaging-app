import zlib from "node:zlib";
import type { NextFunction, Request, Response } from "express";

const COMPRESS_THRESHOLD = 64;

const brotliOptions = {
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
    [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
  },
};

const gzipOptions = {
  level: 5,
};

const fastWeakEtag = (buf: Buffer): string => {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= b + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `W/"${buf.length.toString(36)}-${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}"`;
};

const matchesIfNoneMatch = (header: string | string[] | undefined, etag: string): boolean => {
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (raw === etag || raw === "*") return true;
  if (!raw.includes(",")) return raw.trim() === etag;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed === etag || trimmed === "*") return true;
  }
  return false;
};

const negotiateEncoding = (acceptEncoding: string | undefined): "br" | "gzip" | "deflate" | null => {
  if (!acceptEncoding) return null;
  if (acceptEncoding.includes("br")) return "br";
  if (acceptEncoding.includes("gzip")) return "gzip";
  if (acceptEncoding.includes("deflate")) return "deflate";
  return null;
};

/**
 * Fast JSON response serializer with weak ETag 304 support and native Brotli/Gzip compression.
 */
export const compressJsonMiddleware = (req: Request, res: Response, next: NextFunction) => {
  res.json = ((body: unknown) => {
    const json = JSON.stringify(body);
    if (json === undefined) {
      return res.end();
    }

    const rawBuf = Buffer.from(json, "utf8");

    if ((req.method === "GET" || req.method === "HEAD") && res.statusCode === 200) {
      const etag = fastWeakEtag(rawBuf);
      res.setHeader("ETag", etag);
      if (!res.getHeader("Cache-Control")) {
        res.setHeader("Cache-Control", "private, no-cache");
      }
      if (matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
        res.statusCode = 304;
        res.removeHeader("Content-Length");
        res.removeHeader("Content-Type");
        return res.end();
      }
    }

    if (!res.getHeader("Content-Type")) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    }

    if (req.method === "HEAD" || rawBuf.length < COMPRESS_THRESHOLD || res.getHeader("Content-Encoding")) {
      res.setHeader("Content-Length", rawBuf.length);
      return res.end(req.method === "HEAD" ? undefined : rawBuf);
    }

    const encoding = negotiateEncoding(req.headers["accept-encoding"]);
    res.setHeader("Vary", "Accept-Encoding");

    if (!encoding) {
      res.setHeader("Content-Length", rawBuf.length);
      return res.end(rawBuf);
    }

    const compressed =
      encoding === "br"
        ? zlib.brotliCompressSync(rawBuf, brotliOptions)
        : encoding === "gzip"
          ? zlib.gzipSync(rawBuf, gzipOptions)
          : zlib.deflateSync(rawBuf, gzipOptions);

    if (compressed.length >= rawBuf.length) {
      res.setHeader("Content-Length", rawBuf.length);
      return res.end(rawBuf);
    }

    res.setHeader("Content-Encoding", encoding);
    res.setHeader("Content-Length", compressed.length);
    return res.end(compressed);
  }) as Response["json"];

  next();
};
