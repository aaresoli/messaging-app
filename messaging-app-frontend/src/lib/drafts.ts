import { readStored, writeStored } from "./storage";

const PREFIX = "draft:";

const draftKey = (userId: string, chatId: string) => `${PREFIX}${userId}:${chatId}`;

export const loadDraft = (userId: string, chatId: string) =>
  readStored(draftKey(userId, chatId)) ?? "";

export const saveDraft = (userId: string, chatId: string, text: string) =>
  writeStored(draftKey(userId, chatId), text || null);

/** Drafts are private, so none stay on the device after signing out. */
export const clearDrafts = () => {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // Storage is blocked, so there are none.
  }
};
