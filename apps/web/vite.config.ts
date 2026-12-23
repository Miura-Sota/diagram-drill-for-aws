import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // 既定ではテストで CSS の中身が空になる。styles.css の決まり（入力欄の文字の大きさ）を確かめるため読み込む
  test: { css: true },
});
