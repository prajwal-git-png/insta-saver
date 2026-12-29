import {Component} from 'react';
import type {ErrorInfo, ReactNode} from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {hasError: false, errorMessage: ''};
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Handled gracefully in UI
  }

  private handleReset = () => {
    this.setState({hasError: false, errorMessage: ''});
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <main className="min-h-screen bg-[var(--swiss-white)] text-[var(--swiss-black)] flex items-center justify-center px-6 py-16">
          <div className="w-full max-w-md border-t-2 border-[var(--swiss-black)] pt-6">
            <p className="eyebrow">Recovery</p>
            <h1 className="mt-3 text-3xl">Something interrupted playback</h1>
            <p className="mt-4 text-sm text-[var(--swiss-text)]">
              {this.state.errorMessage} Your locally saved videos remain safe in
              device storage.
            </p>
            <button
              type="button"
              onClick={this.handleReset}
              className="button mt-6 w-full sm:w-auto"
            >
              Reload App
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}
