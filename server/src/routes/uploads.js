import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Router } from "express";
import multer from "multer";
import { env } from "../config/env.js";
import { asyncHandler, badRequest } from "../utils/http.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
});

/** Detects the real image type from the file's first bytes (the client-sent MIME type is not trusted). */
function detectImage(buffer) {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpg";
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buffer.toString("ascii", 4, 8) === "ftyp" && /^(avif|avis)$/.test(buffer.toString("ascii", 8, 12))) return "avif";
  return null;
}

export const publicUploadUrl = (fileName) => `${env.publicUrl}/uploads/${fileName}`;

router.post("/", upload.array("images", 10), asyncHandler(async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw badRequest("Choose at least one image to upload.");
  const prepared = files.map((file) => {
    const extension = detectImage(file.buffer);
    if (!extension) throw badRequest(`${file.originalname} is not a JPG, PNG, WebP or AVIF image.`);
    return { file, name: `${Date.now().toString(36)}-${randomBytes(8).toString("hex")}.${extension}` };
  });
  await mkdir(env.uploadDir, { recursive: true });
  await Promise.all(prepared.map(({ file, name }) => writeFile(join(env.uploadDir, name), file.buffer)));
  res.status(201).json({
    files: prepared.map(({ file, name }) => ({ url: publicUploadUrl(name), name: file.originalname, size: file.size })),
  });
}));

export default router;
