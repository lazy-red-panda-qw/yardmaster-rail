import React from 'react';
import { clearIndexedDBSave } from '../core';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      componentStack: '',
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      error,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[Yardmaster ErrorBoundary]', error, info.componentStack);
    this.setState({
      componentStack: info.componentStack ?? '',
    });
  }

  private handleRetry = (): void => {
    this.setState({
      hasError: false,
      error: null,
      componentStack: '',
    });
  };

  private handleResetYard = async (): Promise<void> => {
    try {
      await clearIndexedDBSave();
    } catch {
      // Ignore storage clear errors and proceed to reload
    }
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const msg = this.state.error?.message ?? '未知渲染异常';
    const stackText = [
      this.state.error?.stack ?? '',
      this.state.componentStack
        ? `\nComponent Stack:${this.state.componentStack}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    return (
      <div className="ym-error-boundary">
        <div className="ym-error-card">
          <h2>调度界面发生异常</h2>
          <p className="ym-error-msg">{msg}</p>
          <pre className="ym-error-stack">{stackText || msg}</pre>
          <div className="ym-error-actions">
            <button
              type="button"
              className="ym-btn ym-btn-primary"
              onClick={this.handleRetry}
            >
              尝试恢复
            </button>
            <button
              type="button"
              className="ym-btn ym-btn-danger"
              onClick={() => void this.handleResetYard()}
            >
              清空自动存档并重置货场
            </button>
          </div>
        </div>
      </div>
    );
  }
}
