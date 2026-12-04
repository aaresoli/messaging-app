import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "./contexts/AuthProvider";
import { prefetchBootstrap } from "./lib/api";
import { AppRoutes, loadAuthPage, loadWorkspace } from "./routes";
import "./index.css";

prefetchBootstrap();

const path = window.location.pathname;
if (path === "/login" || path === "/sign-up") {
  void loadAuthPage();
} else {
  void loadWorkspace();
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);
