import { useQueryClient } from "../lib/query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { apiFetch, clearApiCache, consumeBootstrap } from "../lib/api";
import { clearDrafts } from "../lib/drafts";
import type { User } from "../types";

type AuthContextValue = {
  user: User | null;
  loading: boolean;
  login: (input: { email: string; password: string }) => Promise<void>;
  register: (input: {
    firstName: string;
    lastName: string;
    email: string;
    password: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    const result = await apiFetch<{ user: User }>("/api/auth/me");
    setUser(result.user);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const boot = await consumeBootstrap();
        if (cancelled) return;
        if (boot.authenticated) {
          // Someone who has left a group is only among the senders of its messages.
          queryClient.setQueryData(["usersMap"], {
            ...boot.activeMessages?.senders,
            ...boot.users,
          });
          queryClient.setQueryData(["chats"], boot.chats);
          if (boot.activeChatId && boot.activeMessages) {
            queryClient.setQueryData(["messages", boot.activeChatId], {
              pages: [boot.activeMessages],
              pageParams: [null],
            });
          }
          setUser(boot.user);
        } else {
          setUser(null);
        }
      } catch {
        if (!cancelled) setUser(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [queryClient]);

  const login = useCallback(async (input: { email: string; password: string }) => {
    const result = await apiFetch<{ user: User }>("/api/auth/login", {
      method: "POST",
      body: input,
    });
    setUser(result.user);
  }, []);

  const register = useCallback(
    async (input: {
      firstName: string;
      lastName: string;
      email: string;
      password: string;
    }) => {
      const result = await apiFetch<{ user: User }>("/api/auth/register", {
        method: "POST",
        body: input,
      });
      setUser(result.user);
    },
    [],
  );

  const logout = useCallback(async () => {
    await apiFetch<void>("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    clearApiCache();
    clearDrafts();
    queryClient.clear();
    setUser(null);
  }, [queryClient]);

  const value = useMemo(
    () => ({ user, loading, login, register, logout, refreshUser }),
    [loading, login, logout, refreshUser, register, user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
};
