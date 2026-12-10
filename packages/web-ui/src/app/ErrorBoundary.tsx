import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[TracePulse] Uncaught error:", error, info.componentStack);
  }

  private handleReload = () => {
    this.setState({ hasError: false, error: null });
    window.location.href = import.meta.env.BASE_URL;
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            minHeight: "100vh",
            padding: "2rem",
            fontFamily: "system-ui, sans-serif",
          }}
        >
          <h1 style={{ fontSize: "1.5rem", marginBottom: "0.5rem" }}>Something went wrong</h1>
          <p style={{ color: "#666", marginBottom: "1rem", maxWidth: "32rem", textAlign: "center" }}>
            {"An unexpected error occurred. "}
            {"Your data is safe \u2014 try reloading."}
          </p>
          {this.state.error && (
            <pre
              style={{
                background: "#f5f5f5",
                padding: "1rem",
                borderRadius: "0.5rem",
                fontSize: "0.8rem",
                maxWidth: "40rem",
                overflow: "auto",
                marginBottom: "1rem",
              }}
            >
              {this.state.error.message}
            </pre>
          )}
          <button
            onClick={this.handleReload}
            style={{
              padding: "0.5rem 1.5rem",
              borderRadius: "0.375rem",
              border: "none",
              background: "#2563eb",
              color: "white",
              cursor: "pointer",
              fontSize: "0.9rem",
            }}
          >
            Reload TracePulse
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
