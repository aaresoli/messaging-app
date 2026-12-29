import { Router } from "express";
import { getCurrentUser, requireAuth } from "../middleware/auth.js";
import { searchMessages, searchQuerySchema } from "../services/search.service.js";

export const searchRouter = Router();

searchRouter.get("/search/messages", requireAuth, async (req, res) => {
  const user = getCurrentUser(req);
  res.json(await searchMessages(user.id, searchQuerySchema.parse(req.query)));
});
