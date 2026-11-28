import { Component, type ErrorInfo, type ReactNode } from "react";

/* One screen throwing used to unmount the whole app — a black window with
 * nothing to say why. This catches it at the screen: the shell (nav, top bar)
 * survives, the error is shown, and "Try again" re-mounts the screen. Keyed on
 * the route by the caller, so navigating away also clears it. */
export class ScreenErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[aurea] screen crashed:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-[640px] rounded-panel border border-cream/10 bg-raised p-6">
          <h2 className="font-serif text-lg font-semibold text-cream">This screen hit an error</h2>
          <p className="mt-1 text-sm text-fog">
            The rest of Aurea is fine — switch screens, or try this one again.
          </p>
          <pre className="mt-4 max-h-[240px] overflow-auto whitespace-pre-wrap rounded-lg bg-ink/60 p-3 font-mono text-xs text-cream/80">
            {error.message}
            {error.stack ? `\n\n${error.stack.split("\n").slice(1, 6).join("\n")}` : ""}
          </pre>
          <button
            onClick={() => this.setState({ error: null })}
            className="mt-4 rounded-pill border border-cream/15 px-4 py-1.5 text-xs text-cream/90 transition hover:border-gold/50 hover:text-gold"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }
}
