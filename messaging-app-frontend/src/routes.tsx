import { Navigate, createBrowserRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { useAuth } from "./contexts/AuthProvider";
import { SocketProvider } from "./contexts/SocketProvider";
import AuthPage from "./pages/AuthPage";
import Workspace from "./pages/Workspace";

const Protected = ({ children }: { children: ReactNode }) => {
  const { user, loading } = useAuth();
  if (loading) return <div className="grid min-h-screen place-items-center">Loading</div>;
  if (!user) return <Navigate to="/login" replace />;
  return <SocketProvider>{children}</SocketProvider>;
};

const Public = ({ children }: { children: ReactNode }) => {
  const { user, loading } = useAuth();
  if (loading) return <div className="grid min-h-screen place-items-center">Loading</div>;
  if (user) return <Navigate to="/chats" replace />;
  return children;
};

const router = createBrowserRouter([
  { path: "/", element: <Navigate to="/chats" replace /> },
  {
    path: "/login",
    element: (
      <Public>
        <AuthPage mode="login" />
      </Public>
    )
  },
  {
    path: "/sign-up",
    element: (
      <Public>
        <AuthPage mode="register" />
      </Public>
    )
  },
  {
    path: "/chats",
    element: (
      <Protected>
        <Workspace />
      </Protected>
    )
  },
  { path: "*", element: <Navigate to="/chats" replace /> }
]);

export default router;
