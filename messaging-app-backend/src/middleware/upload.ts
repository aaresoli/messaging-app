import multer from "multer";
import { AppError } from "../errors.js";

export const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024
  },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      cb(new AppError(400, "Only image uploads are supported", "INVALID_FILE_TYPE"));
      return;
    }
    cb(null, true);
  }
});
