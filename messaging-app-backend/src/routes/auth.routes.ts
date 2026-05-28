import { Router } from "express";
import { setCsrfCookie } from "../auth/csrf.js";
import { clearAuthCookies, REFRESH_COOKIE, setAuthCookies, verifyRefreshToken } from "../auth/tokens.js";
import { requireAuth } from "../middleware/auth.js";
import { loginSchema, registerSchema } from "../schemas.js";
import { getUserById, loginUser, registerUser } from "../services/auth.service.js";

export const authRouter = Router();

authRouter.get("/csrf", (_req, res) => {
  const csrfToken = setCsrfCookie(res);
  res.json({ csrfToken });
});

authRouter.post("/register", async (req, res) => {
  const input = registerSchema.parse(req.body);
  const user = await registerUser(input);
  setAuthCookies(res, user);
  res.status(201).json({ user });
});

authRouter.post("/login", async (req, res) => {
  const input = loginSchema.parse(req.body);
  const user = await loginUser(input.email, input.password);
  setAuthCookies(res, user);
  res.json({ user });
});

authRouter.post("/refresh", async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) return res.status(401).json({ message: "Refresh token required" });

  const payload = verifyRefreshToken(token);
  const user = await getUserById(payload.id);
  setAuthCookies(res, user);
  res.json({ user });
});

authRouter.post("/logout", (_req, res) => {
  clearAuthCookies(res);
  res.status(204).send();
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const user = await getUserById(req.user!.id);
  res.json({ user });
});
