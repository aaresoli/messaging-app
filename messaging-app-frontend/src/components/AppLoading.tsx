/** Shown while signing in or loading the app. It waits a moment, so a quick start shows nothing. */
export function AppLoading() {
  return (
    <div role="status" className="grid min-h-dvh animate-appear-late place-items-center">
      <p className="animate-pulse font-serif text-4xl">
        Relay<span className="sr-only"> is loading</span>
      </p>
    </div>
  );
}
