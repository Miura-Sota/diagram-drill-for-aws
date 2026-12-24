import { Component, type ReactNode } from 'react';

/** 想定外のエラーで画面全体が白くならないようにする */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="list">
        <h1>表示中にエラーが起きました</h1>
        <p className="muted">描いた図のデータが壊れている可能性があります。</p>
        <p>
          <a href="#/">お題一覧へ戻る</a>
        </p>
      </main>
    );
  }
}
