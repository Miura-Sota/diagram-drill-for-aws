import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CustomProblem } from '@dojo/shared';
import { describe, expect, it } from 'vitest';
import css from '../styles.css?raw';
import { CustomProblemForm } from './CustomProblemForm';

describe('CustomProblemForm', () => {
  const html = (problem?: CustomProblem) => renderToStaticMarkup(createElement(CustomProblemForm, { problem }));
  it('選んだサービスで確かめられる項目だけを出す', () => {
    expect(html()).toContain('サービスを2つ以上選ぶと出てきます');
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
