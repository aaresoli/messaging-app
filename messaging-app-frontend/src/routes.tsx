import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { AppLoading } from "./components/AppLoading";
import { useAuth } from "./contexts/AuthProvider";
import { Navigate, usePathname } from "./lib/router";

type Loader<T> = () => Promise<{ default: ComponentType<T> }>;

function makePreloadable<T>(loader: Loader<T>) {
  let Resolved: ComponentType<T> | null = null;
  let inflight: Promise<ComponentType<T>> | null = null;

  const preload = () => {
    if (Resolved) return Promise.resolve(Resolved);
    if (!inflight) {
      inflight = loader().then((mod) => {
        Resolved = mod.default;
        return Resolved;
      });
    }
    return inflight;
  };

  function LazyComponent(props: T) {
    const [Comp, setComp] = useState<ComponentType<T> | null>(() => Resolved);

    useEffect(() => {
      if (Comp) return;
      let active = true;
      void preload().then((loaded) => {
        if (active) setComp(() => loaded);
      });
      return () => {
        active = false;
      };
    }, [Comp]);

    if (!Comp) return <AppLoading />;
    const Loaded = Comp as ComponentType<Record<string, unknown>>;
    return <Loaded {...(props as Record<string, unknown>)} />;
  }

  return { Component: LazyComponent, preload };
}

const authModule = makePreloadable(() => import("./pages/AuthPage"));
const workspaceModule = makePreloadable(() => import("./pages/Workspace"));

export const loadAuthPage = authModule.preload;
export const loadWorkspace = workspaceModule.preload;

const AuthPage = authModule.Component;
const Workspace = workspaceModule.Component;

const Protected = ({ children }: { children: ReactNode }) => {
  const { user, loading } = useAuth();
  if (loading) return <AppLoading />;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
};

const Public = ({ children }: { children: ReactNode }) => {
  const { user, loading } = useAuth();
  if (loading) return <AppLoading />;
  if (user) return <Navigate to="/chats" replace />;
  return <>{children}</>;
};

export function AppRoutes() {
  const pathname = usePathname();

  if (pathname === "/login") {
    return (
      <Public>
        <AuthPage mode="login" />
      </Public>
    );
  }

  if (pathname === "/sign-up") {
    return (
      <Public>
        <AuthPage mode="register" />
      </Public>
    );
  }

  if (pathname === "/chats") {
    return (
      <Protected>
        <Workspace />
      </Protected>
    );
  }

  return <Navigate to="/chats" replace />;
}
