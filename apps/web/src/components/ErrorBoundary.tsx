import { Component, type ReactNode } from 'react';

/** 想定外のエラーで画面全体が白くならないようにする。whole は、アプリ全体を包むとき */
export class ErrorBoundary extends Component<{ children: ReactNode; whole?: boolean }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.whole)
      return (
        <main className="list">
          <h1>画面を表示できなくなりました</h1>
          <p className="muted">ページの翻訳や拡張機能を使っていると、起きることがあります。</p>
          <p>
            <button type="button" onClick={() => location.reload()}>読み込み直す</button>
          </p>
        </main>
      );
    return (
      <main className="list">
        <h1>表示中にエラーが起きました</h1>
        <p className="muted">描いた図のデータが壊れている可能性があります。</p>
        <p>
          <a href="/">お題一覧へ戻る</a>
        </p>
      </main>
    );
  }
}
