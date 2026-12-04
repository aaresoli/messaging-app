import { Router } from "express";
import { getCurrentUser, requireAuth } from "../middleware/auth.js";
import { sendWire3 } from "../middleware/compress.js";
import { imageUpload } from "../middleware/upload.js";
import { aboutSchema } from "../schemas.js";
import { listUsers, updateAbout, updateAvatar } from "../services/user.service.js";
import { encodeWireUsers, wantsWireV2, wantsWireV3 } from "../wire/httpWire.js";
import { encodeWire3Users } from "../wire/httpWire3.js";

export const userRouter = Router();

userRouter.use(requireAuth);

userRouter.get("/users", async (req, res) => {
  const user = getCurrentUser(req);
  const users = await listUsers(user.id);
  if (wantsWireV3(req.headers)) {
    return sendWire3(req, res, encodeWire3Users(users));
  }
  if (wantsWireV2(req.headers)) {
    res.setHeader("X-Wire", "2");
    return res.json(encodeWireUsers(users));
  }
  res.json({ users });
});

userRouter.patch("/users/me/about", async (req, res) => {
  const user = getCurrentUser(req);
  const input = aboutSchema.parse(req.body);
  res.json({ user: await updateAbout(user.id, input.about) });
});

userRouter.post("/users/me/avatar", imageUpload.single("avatar"), async (req, res) => {
  const user = getCurrentUser(req);
  res.json({ user: await updateAvatar(user.id, req.file) });
});
