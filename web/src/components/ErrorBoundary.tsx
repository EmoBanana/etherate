import { Component, type ErrorInfo, type ReactNode } from "react";
import { Problem } from "./ui";

type Props = { children: ReactNode; /** A new value (the page's path) clears the error. */ resetKey?: string };

/** A page that breaks while rendering shows what happened instead of a blank screen. */
export class ErrorBoundary extends Component<Props, { error?: Error }> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Etherate page error:", error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: undefined });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="mx-auto max-w-3xl space-y-4" role="alert">
        <h1 className="text-h2">This page couldn't be shown</h1>
        <p className="max-w-[62ch] text-ink-2">
          Something broke in the page while drawing it. Nothing changed on the server: a job keeps running, and its receipts are still written.
        </p>
        <Problem>{error.message || String(error)}</Problem>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn btn-quiet text-small" onClick={() => window.location.reload()}>
            Reload the page
          </button>
          <a href="/jobs" className="btn btn-quiet text-small">
            Go to the jobs
          </a>
        </div>
      </div>
    );
  }
}
