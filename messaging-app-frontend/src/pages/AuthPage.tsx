import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate } from "../lib/router";
import { Mail, MessageSquareText, ShieldCheck, UserRound, KeyRound } from "../components/Icons";
import { useAuth } from "../contexts/AuthProvider";

type AuthMode = "login" | "register";

export default function AuthPage({ mode }: { mode: AuthMode }) {
  const navigate = useNavigate();
  const { login, register } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isRegister = mode === "register";

  useEffect(() => {
    document.title = isRegister ? "Create account · Relay" : "Log in · Relay";
  }, [isRegister]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLoading(true);
    setError(null);
    const formData = new FormData(event.currentTarget);

    try {
      if (isRegister) {
        await register({
          firstName: String(formData.get("firstName") ?? ""),
          lastName: String(formData.get("lastName") ?? ""),
          email: String(formData.get("email") ?? ""),
          password: String(formData.get("password") ?? "")
        });
      } else {
        await login({
          email: String(formData.get("email") ?? ""),
          password: String(formData.get("password") ?? "")
        });
      }
      navigate("/chats", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  };

  const demoLogin = async () => {
    setLoading(true);
    setError(null);
    try {
      await login({ email: "user1@example.com", password: "pass123" });
      navigate("/chats", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Demo account is not available");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="grid min-h-dvh grid-cols-1 overflow-hidden lg:grid-cols-[minmax(420px,520px)_1fr]">
      <section className="flex min-h-dvh items-center justify-center px-6 py-10">
        <div className="w-full max-w-md">
          <div className="mb-10 flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-full bg-action text-on-action">
              <MessageSquareText size={22} />
            </span>
            <div>
              <p className="font-serif text-3xl leading-none">Relay</p>
              <p className="text-sm text-muted">Fast team messaging</p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <h1 className="font-serif text-5xl leading-tight">
                {isRegister ? "Create your account" : "Welcome back"}
              </h1>
              <p className="mt-3 max-w-sm text-sm leading-6 text-muted">
                {isRegister
                  ? "Start with a clean, realtime workspace built for focused conversations."
                  : "Sign in to continue your conversations across direct and group chats."}
              </p>
            </div>

            {isRegister && (
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted">First</span>
                  <span className="field flex items-center gap-2 rounded-t border-b border-line px-1 py-2">
                    <UserRound size={18} className="text-muted" />
                    <input name="firstName" required maxLength={40} autoComplete="given-name" className="w-full bg-transparent" />
                  </span>
                </label>
                <label className="space-y-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted">Last</span>
                  <span className="field flex items-center gap-2 rounded-t border-b border-line px-1 py-2">
                    <UserRound size={18} className="text-muted" />
                    <input name="lastName" required maxLength={40} autoComplete="family-name" className="w-full bg-transparent" />
                  </span>
                </label>
              </div>
            )}

            <label className="block space-y-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted">Email</span>
              <span className="field flex items-center gap-2 rounded-t border-b border-line px-1 py-2">
                <Mail size={18} className="text-muted" />
                <input
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  className="w-full bg-transparent"
                  placeholder="you@example.com"
                />
              </span>
            </label>

            <label className="block space-y-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted">Password</span>
              <span className="field flex items-center gap-2 rounded-t border-b border-line px-1 py-2">
                <KeyRound size={18} className="text-muted" />
                <input
                  name="password"
                  type="password"
                  required
                  minLength={isRegister ? 8 : 1}
                  autoComplete={isRegister ? "new-password" : "current-password"}
                  className="w-full bg-transparent"
                  placeholder={isRegister ? "Minimum 8 characters" : "Your password"}
                />
              </span>
            </label>

            {error && (
              <div role="alert" className="rounded-md border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral">
                {error}
              </div>
            )}

            <div className="flex flex-col gap-3 pt-2">
              <button
                type="submit"
                disabled={loading}
                className="h-12 rounded-md bg-action px-5 font-semibold text-on-action transition hover:bg-action-hover disabled:opacity-60"
              >
                {loading ? "Please wait…" : isRegister ? "Create account" : "Sign in"}
              </button>
              {!isRegister && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={demoLogin}
                  className="h-12 rounded-md border border-line bg-panel px-5 font-semibold text-ink transition hover:border-fern hover:text-fern disabled:opacity-60"
                >
                  Try demo account
                </button>
              )}
            </div>

            <p className="text-sm text-muted">
              {isRegister ? "Already have an account?" : "Need an account?"}{" "}
              <Link className="font-semibold text-fern underline-offset-4 hover:underline" to={isRegister ? "/login" : "/sign-up"}>
                {isRegister ? "Sign in" : "Create one"}
              </Link>
            </p>
          </form>
        </div>
      </section>

      <section className="relative hidden min-h-dvh bg-ink text-panel lg:block">
        <div className="absolute inset-0 bg-[linear-gradient(135deg,rgba(247,243,236,.14)_0_1px,transparent_1px_18px)]" />
        <div className="relative flex h-full flex-col justify-between p-12">
          <div className="max-w-xl">
            <p className="mb-6 inline-flex items-center gap-2 rounded-full border border-white/25 px-3 py-1 text-sm text-panel/80">
              <ShieldCheck size={16} /> Standard secure messaging
            </p>
            <h2 className="font-serif text-7xl leading-[0.9]">Quick replies. Calm workspace.</h2>
          </div>
          <div className="grid max-w-2xl grid-cols-3 gap-4">
            {["Direct", "Groups", "Media"].map((item) => (
              <div key={item} className="border-t border-white/30 pt-4">
                <p className="text-2xl font-semibold">{item}</p>
                <p className="mt-2 text-sm leading-6 text-panel/65">
                  {item === "Direct"
                    ? "One-to-one threads with realtime presence."
                    : item === "Groups"
                      ? "Small team rooms with unread counts."
                      : "Image messages with safe upload limits."}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
