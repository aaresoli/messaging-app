import type { BootstrapResponse } from "../types";

export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";

let csrfToken: string | null = null;
let refreshPromise: Promise<void> | null = null;
let bootstrapPromise: Promise<BootstrapResponse> | null = null;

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
  const cookieToken = getCookie("messaging_csrf");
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

export const fetchBootstrap = async (): Promise<BootstrapResponse> => {
  const response = await fetch(`${API_URL}/api/auth/bootstrap`, {
    credentials: "include",
  });
  if (!response.ok) throw new Error("Unable to initialize session");
  const data = (await response.json()) as BootstrapResponse;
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

  if (!isFormData && options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers.set("x-csrf-token", await getCsrfToken());
  }

  let requestBody: BodyInit | null | undefined;
  if (isFormData || typeof options.body === "string") {
    requestBody = options.body as BodyInit;
  } else if (options.body == null) {
    requestBody = options.body;
  } else {
    requestBody = JSON.stringify(options.body);
  }

  const response = await fetch(`${API_URL}${path}`, {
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

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: "Request failed" }));
    throw new Error(error.message ?? "Request failed");
  }

  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
