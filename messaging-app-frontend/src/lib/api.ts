import type { BootstrapResponse, Chat, Message, User, UsersMap } from "../types";
import { decodeWire3 } from "./httpWire3";

export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";

const MAX_GET_CACHE_ENTRIES = 100;

let csrfToken: string | null = null;
let refreshPromise: Promise<void> | null = null;
let bootstrapPromise: Promise<BootstrapResponse> | null = null;
let currentUserId: string | null = null;

const getCache = new Map<string, { etag: string; data: unknown }>();
const knownUserIds = new Set<string>();
const chatMemberIds = new Map<string, string[]>();

export const clearApiCache = () => {
  getCache.clear();
  knownUserIds.clear();
  chatMemberIds.clear();
  currentUserId = null;
};

const setCachedGet = (key: string, etag: string, data: unknown) => {
  if (getCache.has(key)) getCache.delete(key);
  getCache.set(key, { etag, data });
  if (getCache.size > MAX_GET_CACHE_ENTRIES) {
    const oldest = getCache.keys().next().value;
    if (oldest !== undefined) getCache.delete(oldest);
  }
};

const recordKnownUsersFromPayload = (data: unknown) => {
  if (!data || typeof data !== "object") return;
  const obj = data as {
    authenticated?: boolean;
    user?: User;
    users?: UsersMap | User[];
    chats?: Chat[];
    chat?: Chat;
    senders?: Record<string, unknown>;
  };

  if (obj.user?.id) {
    knownUserIds.add(obj.user.id);
    currentUserId = obj.user.id;
  }
  if (Array.isArray(obj.users)) {
    for (const u of obj.users) {
      if (u?.id) knownUserIds.add(u.id);
    }
  } else if (obj.users && typeof obj.users === "object") {
    for (const id of Object.keys(obj.users)) {
      knownUserIds.add(id);
    }
  }
  if (obj.senders && typeof obj.senders === "object") {
    for (const id of Object.keys(obj.senders)) {
      knownUserIds.add(id);
    }
  }
  if (Array.isArray(obj.chats)) {
    for (const c of obj.chats) {
      if (c?.id && Array.isArray(c.memberIds)) {
        chatMemberIds.set(c.id, c.memberIds);
      }
    }
  }
  if (obj.chat?.id && Array.isArray(obj.chat.memberIds)) {
    chatMemberIds.set(obj.chat.id, obj.chat.memberIds);
  }
};

const maybeAppendSendersParam = (path: string): string => {
  const match = /^\/api\/chats\/([^/?]+)\/messages(?:\?(.*))?$/.exec(path);
  if (!match || path.includes("senders=")) return path;
  const members = chatMemberIds.get(match[1]);
  if (!members || members.length === 0) return path;
  if (!members.every((id) => knownUserIds.has(id))) return path;
  return path.includes("?") ? `${path}&senders=0` : `${path}?senders=0`;
};

const invalidateGetCacheForMutation = (path: string) => {
  if (path.startsWith("/api/auth/")) {
    clearApiCache();
    return;
  }
  if (path.startsWith("/api/chats")) {
    getCache.delete("/api/chats");
    getCache.delete("/api/auth/bootstrap");
    const chatMatch = /^\/api\/chats\/([^/?]+)/.exec(path);
    if (chatMatch) {
      const prefix = `/api/chats/${chatMatch[1]}/messages`;
      for (const key of getCache.keys()) {
        if (key.startsWith(prefix)) getCache.delete(key);
      }
    }
    return;
  }
  if (path.startsWith("/api/users")) {
    getCache.delete("/api/users");
    getCache.delete("/api/chats");
    getCache.delete("/api/auth/bootstrap");
    getCache.delete("/api/auth/me");
  }
};

export const setCsrfToken = (token: string) => {
  csrfToken = token;
};

const getCookie = (name: string) =>
  document.cookie
    .split("; ")
    .find((row) => row.startsWith(`${name}=`))
    ?.split("=")[1];

export const getCsrfToken = async () => {
  if (csrfToken) return csrfToken;
  const cookieToken = getCookie("mc");
  if (cookieToken) {
    csrfToken = decodeURIComponent(cookieToken);
    return csrfToken;
  }

  const response = await fetch(`${API_URL}/api/auth/csrf`, {
    credentials: "include",
  });
  if (!response.ok) throw new Error("Unable to prepare secure request");
  const data = (await response.json()) as { csrfToken: string };
  csrfToken = data.csrfToken;
  return csrfToken;
};

const decodeResponsePayload = async <T>(response: Response): Promise<T> => {
  const contentType = response.headers.get("Content-Type") ?? "";
  if (contentType.includes("application/x-w3")) {
    const buf = new Uint8Array(await response.arrayBuffer());
    return decodeWire3<T>(buf);
  }
  const raw = await response.json();
  if (
    raw !== null &&
    typeof raw === "object" &&
    (raw as { w?: unknown }).w === 2 &&
    typeof (raw as { k?: unknown }).k === "string"
  ) {
    const { decodeWirePayload } = await import("./httpWire");
    return decodeWirePayload<T>(raw);
  }
  return raw as T;
};

export const fetchBootstrap = async (): Promise<BootstrapResponse> => {
  const path = "/api/auth/bootstrap";
  const cached = getCache.get(path);
  const headers: Record<string, string> = { "x-wire": "3" };
  if (cached) {
    headers["If-None-Match"] = cached.etag;
  }

  const response = await fetch(`${API_URL}${path}`, {
    credentials: "include",
    headers,
  });

  if (response.status === 304 && cached) {
    const cachedData = cached.data as BootstrapResponse;
    if (cachedData.csrfToken) setCsrfToken(cachedData.csrfToken);
    return cachedData;
  }

  if (!response.ok) throw new Error("Unable to initialize session");
  const data = await decodeResponsePayload<BootstrapResponse>(response);
  const etag = response.headers.get("ETag");
  if (etag) {
    setCachedGet(path, etag, data);
  } else {
    getCache.delete(path);
  }
  recordKnownUsersFromPayload(data);
  if (data.csrfToken) setCsrfToken(data.csrfToken);
  return data;
};

export const prefetchBootstrap = () => {
  if (!bootstrapPromise) {
    bootstrapPromise = fetchBootstrap();
  }
  return bootstrapPromise;
};

export const consumeBootstrap = () => {
  const current = bootstrapPromise ?? fetchBootstrap();
  bootstrapPromise = null;
  return current;
};

type ApiOptions = Omit<RequestInit, "body"> & {
  body?: BodyInit | object | null;
  skipRefresh?: boolean;
};

const refreshSession = async () => {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      const token = await getCsrfToken();
      const response = await fetch(`${API_URL}/api/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: {
          "x-csrf-token": token,
        },
      });
      if (!response.ok) throw new Error("Session expired");
    })().finally(() => {
      refreshPromise = null;
    });
  }
  await refreshPromise;
};

export async function apiFetch<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const method = options.method?.toUpperCase() ?? "GET";
  const headers = new Headers(options.headers);
  const isFormData = options.body instanceof FormData;
  const isReadOnly = method === "GET" || method === "HEAD";

  let requestPath = path;
  let cachedEntry: { etag: string; data: unknown } | undefined;

  if (!headers.has("x-wire")) {
    headers.set("x-wire", "3");
  }

  if (method === "GET") {
    requestPath = maybeAppendSendersParam(path);
    cachedEntry = getCache.get(requestPath);
    if (cachedEntry && !headers.has("If-None-Match")) {
      headers.set("If-None-Match", cachedEntry.etag);
    }
  } else if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    invalidateGetCacheForMutation(path);
    headers.set("x-csrf-token", await getCsrfToken());
  }

  if (!isFormData && options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let requestBody: BodyInit | null | undefined;
  if (isFormData || typeof options.body === "string") {
    requestBody = options.body as BodyInit;
  } else if (options.body == null) {
    requestBody = options.body;
  } else {
    requestBody = JSON.stringify(options.body);
  }

  const response = await fetch(`${API_URL}${requestPath}`, {
    ...options,
    method,
    credentials: "include",
    headers,
    body: requestBody,
  });

  if (response.status === 401 && !options.skipRefresh) {
    await refreshSession();
    return apiFetch<T>(path, { ...options, skipRefresh: true });
  }

  if (response.status === 304 && isReadOnly && cachedEntry) {
    return cachedEntry.data as T;
  }

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: "Request failed" }));
    throw new Error(error.message ?? "Request failed");
  }

  if (response.status === 204) return undefined as T;

  const data = await decodeResponsePayload<T>(response);

  if (
    method === "POST" &&
    data &&
    typeof data === "object" &&
    "message" in data &&
    (data as { message?: Partial<Message> }).message?.content === undefined
  ) {
    const postMatch = /^\/api\/chats\/([^/?]+)\/messages$/.exec(path);
    const msg = (data as { message: Partial<Message> }).message;
    if (postMatch) {
      msg.chatId = postMatch[1];
      if (currentUserId) msg.senderId = currentUserId;
    }
    if (!isFormData && options.body && typeof options.body === "object") {
      const sent = options.body as { content?: string; clientMessageId?: string };
      if (sent.content !== undefined) msg.content = sent.content;
      if (sent.clientMessageId) msg.clientMessageId = sent.clientMessageId;
    }
  }

  if (method === "GET") {
    const etag = response.headers.get("ETag");
    if (etag) {
      setCachedGet(requestPath, etag, data);
    } else {
      getCache.delete(requestPath);
    }
  }
  recordKnownUsersFromPayload(data);

  return data;
}
