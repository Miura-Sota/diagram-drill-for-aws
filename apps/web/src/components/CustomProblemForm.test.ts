import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CustomProblem } from '@dojo/shared';
import { describe, expect, it } from 'vitest';
import css from '../styles.css?raw';
import { CustomProblemForm } from './CustomProblemForm';

describe('CustomProblemForm', () => {
  const store = (place: 'account' | 'browser') => ({ place, save: async () => 'ok' as const, remove: async () => true });
  const html = (problem?: CustomProblem, place: 'account' | 'browser' = 'browser') =>
    renderToStaticMarkup(createElement(CustomProblemForm, { problem, store: store(place) }));
  it('どこに保存されるかを、ログインの有無で書き分ける', () => {
    expect(html()).toContain('このブラウザの中だけに保存されます');
    expect(html(undefined, 'account')).toContain('アカウントに保存され');
    expect(html(undefined, 'account')).not.toContain('ブラウザの中だけ');
  });
  it('選んだサービスで確かめられる項目だけを出す', () => {
    expect(html()).toContain('ECS・RDS・S3のどれかを足すと、項目が出てきます');
    expect(html()).not.toContain('「ユーザー」と、');
    expect(html({ id: 'my-1', title: '題', scenario: '', requirements: ['あ'], palette: ['vpc'], checks: [] })).toContain('「ユーザー」と、');
    const mine = html({ id: 'my-1', title: '題', scenario: '', requirements: ['あ', 'い'], palette: ['user', 'route53'], checks: ['dns'] });
    expect(mine).toContain('利用者がDNSで行き先を調べている');
    expect(mine).not.toContain('CDN経由で配信している');
    expect(mine).toContain('採点する項目（1）');
    expect(mine).toMatch(/<textarea[^>]*>あ\nい<\/textarea>/);
  });
  it('書いた文をHTMLとして扱わず、文字の欄はすべて16px以上の見た目を使う', () => {
    const out = html({ id: 'my-1', title: '"><img src=x>', scenario: '</textarea><script>', requirements: ['<b>'], palette: ['user', 'route53'], checks: ['dns'] });
    expect(out).not.toMatch(/<img src=x>|<script>|<b>/);
    expect(out.match(/<(input|textarea)(?![^>]*type="checkbox")[^>]*>/g)).toHaveLength(3);
    expect(out.match(/<(input|textarea)[^>]*class="text"/g)).toHaveLength(3);
    expect(Number(/\.custom-form \.text \{[^}]*font-size: (\d+)px/.exec(css)?.[1])).toBeGreaterThanOrEqual(16);
  });
});
