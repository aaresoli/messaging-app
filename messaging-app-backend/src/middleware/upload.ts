import type { RequestHandler } from "express";
import multer from "multer";
import { AppError } from "../errors.js";

const invalidType = () =>
  new AppError(400, "Only JPEG, PNG, GIF, WebP and AVIF images are supported", "INVALID_FILE_TYPE");

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG_SIGNATURE = Buffer.from("ffd8ff", "hex");

const isAvif = (file: Buffer) => {
  if (file.length < 16 || file.toString("latin1", 4, 8) !== "ftyp") return false;
  // The main brand sits at byte 8, the compatible ones from byte 16 to the end of the first box.
  const boxEnd = Math.min(file.readUInt32BE(0), file.length, 256);
  for (let at = 8; at + 4 <= boxEnd; at += at === 8 ? 8 : 4) {
    if (["avif", "avis"].includes(file.toString("latin1", at, at + 4))) return true;
  }
  return false;
};

/** Reads the type from the file itself. SVG is left out on purpose: it can carry scripts. */
export const detectImageType = (file: Buffer): string | null => {
  if (file.subarray(0, 3).equals(JPEG_SIGNATURE)) return "image/jpeg";
  if (file.subarray(0, 8).equals(PNG_SIGNATURE)) return "image/png";
  if (["GIF87a", "GIF89a"].includes(file.toString("latin1", 0, 6))) return "image/gif";
  if (file.toString("latin1", 0, 4) === "RIFF" && file.toString("latin1", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return isAvif(file) ? "image/avif" : null;
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024
  },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      cb(invalidType());
      return;
    }
    cb(null, true);
  }
});

const checkContent = (file: Express.Multer.File) => {
  const type = detectImageType(file.buffer);
  if (!type) return invalidType();
  // The browser's claim is stored and passed on to the image host, so replace it.
  file.mimetype = type;
};

export const imageUpload = {
  single: (field: string): RequestHandler => {
    const receive = upload.single(field);
    // Nothing may throw in this callback: Express does not catch it, so the server would stop.
    return (req, res, next) =>
      receive(req, res, (error?: unknown) =>
        next(error ?? (req.file ? checkContent(req.file) : undefined)),
      );
  }
};
