import React, { Component, type ReactNode } from 'react';
import { getReadableErrorMessage } from '../lib/firebase';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: getReadableErrorMessage(error),
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Unhandled application error:', error, info);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#faf8f4] text-[#26221e] flex items-center justify-center px-6 py-16">
          <div className="max-w-md text-center space-y-5">
            <h1 className="font-serif-display text-4xl font-medium tracking-tight text-[#26221e]">
              Something went quiet
            </h1>
            <p className="text-sm leading-relaxed text-[#655d54]">
              {this.state.errorMessage || 'We ran into an unexpected error loading the gallery.'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center px-6 py-2.5 text-sm font-medium text-[#faf8f4] bg-[#5e4b3a] hover:bg-[#493a2c] rounded-lg transition-colors whitespace-nowrap"
            >
              Reload Gallery
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
