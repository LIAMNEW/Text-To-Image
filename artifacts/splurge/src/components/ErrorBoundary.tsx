import { Component, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { error: Error | null };

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    if (typeof window !== "undefined") {
      // eslint-disable-next-line no-console
      console.error("[SPLURGE] uncaught render error", error, info);
    }
  }

  reset = () => {
    this.setState({ error: null });
    if (typeof window !== "undefined") {
      window.location.assign(import.meta.env.BASE_URL || "/");
    }
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="min-h-screen w-full flex items-center justify-center px-6 paper-noise bg-paper">
        <div className="max-w-md text-center">
          <div className="eyebrow mb-6">— Something gave way —</div>
          <h1 className="serif text-[40px] leading-[1.05] mb-4">
            A small <span className="serif-it">interruption</span>.
          </h1>
          <p className="text-[14px] text-ink/70 mb-10 leading-relaxed">
            The page tripped on something unexpected. No money changed hands. Begin again.
          </p>
          <button
            onClick={this.reset}
            className="serif-it text-[20px] text-accent border-b border-accent hover:text-ink hover:border-ink transition-colors duration-300"
          >
            Begin again →
          </button>
        </div>
      </div>
    );
  }
}
