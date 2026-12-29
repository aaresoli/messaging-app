import { Router, type Request, type Response } from "express";
import { CSRF_COOKIE, isValidCsrfToken, setCsrfCookie } from "../auth/csrf.js";
import {
  ACCESS_COOKIE,
  ACCESS_TTL_SEC,
  REFRESH_COOKIE,
  clearAuthCookies,
  setAuthCookies,
  verifyAccessToken,
  verifyRefreshToken,
  type AuthUser,
  type Session,
} from "../auth/tokens.js";
import { requireAuth } from "../middleware/auth.js";
import { sendWire3 } from "../middleware/compress.js";
import { closeSessionSockets, renewSessionSockets } from "../realtime/sessionSockets.js";
import { loginSchema, registerSchema } from "../schemas.js";
import { getUserById, loginUser, registerUser } from "../services/auth.service.js";
import { getBootstrapChatsAndMessages } from "../services/chat.service.js";
import { encodeWireBootstrap, wantsWireV2, wantsWireV3 } from "../wire/httpWire.js";
import { encodeWire3Bootstrap } from "../wire/httpWire3.js";

export const authRouter = Router();

/** The session of the browser that sent this request, from whichever cookie is still valid. */
const readSessionId = (req: Request) => {
  for (const [token, verify] of [
    [req.cookies?.[ACCESS_COOKIE], verifyAccessToken],
    [req.cookies?.[REFRESH_COOKIE], verifyRefreshToken],
  ] as const) {
    try {
      if (token) return verify(token).sessionId;
    } catch {
      // Expired or invalid: try the other one.
    }
  }
  return undefined;
};

const startSession = (req: Request, res: Response, user: AuthUser) => {
  // Signing in again replaces this browser's cookies, so its older sockets have to go too.
  closeSessionSockets(readSessionId(req));
  setAuthCookies(res, user);
};

const renewSession = (res: Response, user: AuthUser, sessionId: string | undefined) => {
  setAuthCookies(res, user, sessionId);
  renewSessionSockets(sessionId, Date.now() + ACCESS_TTL_SEC * 1000);
};

authRouter.get("/csrf", (_req, res) => {
  const csrfToken = setCsrfCookie(res);
  res.json({ csrfToken });
});

authRouter.post("/register", async (req, res) => {
  const input = registerSchema.parse(req.body);
  const user = await registerUser(input);
  startSession(req, res, user);
  res.status(201).json({ user });
});

authRouter.post("/login", async (req, res) => {
  const input = loginSchema.parse(req.body);
  const user = await loginUser(input.email, input.password);
  startSession(req, res, user);
  res.json({ user });
});

authRouter.post("/refresh", async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) return res.status(401).json({ message: "Refresh token required" });

  const payload = verifyRefreshToken(token);
  const user = await getUserById(payload.id);
  renewSession(res, user, payload.sessionId);
  res.json({ user });
});

authRouter.post("/logout", (req, res) => {
  closeSessionSockets(readSessionId(req));
  clearAuthCookies(res);
  res.status(204).send();
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const user = await getUserById(req.user!.id);
  res.json({ user });
});

/**
 * Single-roundtrip bootstrap endpoint: validates session (refreshing transparently if needed),
 * ensures a CSRF token, and preloads user + chats + initial active chat messages.
 */
authRouter.get("/bootstrap", async (req, res) => {
  const existingCsrf = req.cookies?.[CSRF_COOKIE];
  const csrfToken = isValidCsrfToken(existingCsrf)
    ? existingCsrf!
    : setCsrfCookie(res);

  let authUser: Session | null = null;
  let refreshed = false;

  const accessToken = req.cookies?.[ACCESS_COOKIE];
  if (accessToken) {
    try {
      authUser = verifyAccessToken(accessToken);
    } catch {
      authUser = null;
    }
  }

  if (!authUser) {
    const refreshToken = req.cookies?.[REFRESH_COOKIE];
    if (refreshToken) {
      try {
        authUser = verifyRefreshToken(refreshToken);
        refreshed = true;
      } catch {
        authUser = null;
      }
    }
  }

  const wireV3 = wantsWireV3(req.headers);
  const wireV2 = wantsWireV2(req.headers);

  if (!authUser) {
    res.locals.skipEtag = true;
    if (wireV3) {
      return sendWire3(req, res, encodeWire3Bootstrap({ authenticated: false, csrfToken }));
    }
    if (wireV2) {
      res.setHeader("X-Wire", "2");
      return res.json(encodeWireBootstrap({ authenticated: false, csrfToken }));
    }
    return res.json({ authenticated: false, csrfToken });
  }

  try {
    const [user, bootData] = await Promise.all([
      getUserById(authUser.id),
      getBootstrapChatsAndMessages(authUser.id),
    ]);

    if (refreshed) {
      renewSession(res, user, authUser.sessionId);
    }

    const payload = {
      authenticated: true as const,
      csrfToken,
      user,
      chats: bootData.chats,
      users: bootData.users,
      activeChatId: bootData.activeChatId,
      activeMessages: bootData.activeMessages,
    };

    if (wireV3) {
      return sendWire3(req, res, encodeWire3Bootstrap(payload));
    }

    if (wireV2) {
      res.setHeader("X-Wire", "2");
      return res.json(encodeWireBootstrap(payload));
    }

    return res.json(payload);
  } catch {
    res.locals.skipEtag = true;
    if (wireV3) {
      return sendWire3(req, res, encodeWire3Bootstrap({ authenticated: false, csrfToken }));
    }
    if (wireV2) {
      res.setHeader("X-Wire", "2");
      return res.json(encodeWireBootstrap({ authenticated: false, csrfToken }));
    }
    return res.json({ authenticated: false, csrfToken });
  }
});
