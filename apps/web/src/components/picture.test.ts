import { describe, expect, it } from 'vitest';
import { findProblem, type Diagram } from '@dojo/shared';
import { canSave, drawPicture, fileName, layoutPicture, pictureScale, wrap } from './picture';

/** 半角を6px、全角を12pxとみなす */
const measure = (t: string) => [...t].reduce((w, c) => w + (c.charCodeAt(0) < 0x80 ? 6 : 12), 0);
const node = (id: string, serviceId: string, x: number, y: number, options = {}) => ({ id, serviceId, x, y, w: 120, h: 64, options });
const LOOK = { ink: '#000', muted: '#555', line: '#777', bg: '#fff', quiet: '#eee', font: 'sans-serif', frame: () => '#808' };

/** 描いた文字とアイコンだけを記録する、canvas の代わり */
function fakeCtx() {
  const texts: string[] = [];
  const images: number[][] = [];
  const own = { texts, images, measureText: (t: string) => ({ width: measure(t) }), fillText: (t: string) => texts.push(t), drawImage: (_: unknown, ...at: number[]) => images.push(at) };
  const ctx = new Proxy(own as Record<string, unknown>, { get: (o, k: string) => (k in o ? o[k] : () => {}), set: () => true });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, images };
}

describe('図の画像', () => {
  const diagram: Diagram = {
    nodes: [node('a', 'cloudfront', 1000, 800), node('b', 's3', 1300, 800, { versioning: true }), node('x', 'no-such-service', 0, 0)],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
  };

  it('図のまわりの空白を切り詰め、題名と出典が入る', () => {
    const { ctx, texts, images } = fakeCtx();
    const layout = layoutPicture(ctx, diagram, '企業の静的Webサイト', 'sans-serif');
    expect(layout.width).toBe(640);
    expect(layout.height).toBeLessThan(400);
    for (const n of layout.nodes) {
      expect(n.x + layout.shift.x).toBeGreaterThanOrEqual(24);
      expect(n.x + n.w + layout.shift.x).toBeLessThanOrEqual(layout.width - 24);
    }
    drawPicture(ctx, diagram, layout, new Map([['cloudfront', {}], ['s3', {}]]) as Map<string, CanvasImageSource>, LOOK);
    const all = texts.join('');
    // CC BY-ND 2.0 の条件（作品名、著作権者、利用条件の場所）。画像だけが渡っても分かるように
    for (const t of ['企業の静的Webサイト', 'AWS Icons for PlantUML', '© Amazon.com, Inc. or its affiliates', 'CC BY-ND 2.0', 'https://creativecommons.org/licenses/by-nd/2.0/', '改変なし']) expect(all).toContain(t);
    expect(all).toContain('CloudFront');
    // 知らないサービスは描かない。アイコンは縦横の比を変えない
    expect(images).toHaveLength(2);
    for (const [, , w, h] of images) expect(w).toBe(h);
  });

  it('横に長い図は、画像の幅も広がる', () => {
    const { ctx } = fakeCtx();
    const wide = layoutPicture(ctx, { nodes: [node('a', 's3', 0, 0), node('b', 's3', 2000, 0)], edges: [] }, 'x', 'sans-serif');
    expect(wide.width).toBe(2120 + 48);
  });

  it('前提の枠と、描いた枠も入り、はみ出さない', () => {
    const ec = findProblem('ec-three-tier')!;
    const own = findProblem('vpc-web-tier')!;
    for (const p of [ec, own]) {
      const given = p.network?.nodes ?? [];
      const { ctx, texts, images } = fakeCtx();
      const layout = layoutPicture(ctx, p.modelAnswer, p.title, 'sans-serif', given);
      for (const n of [...given, ...layout.nodes]) expect(n.x + n.w + layout.shift.x).toBeLessThanOrEqual(layout.width - 24);
      const ids = [...given, ...p.modelAnswer.nodes].map((n) => n.serviceId);
      drawPicture(ctx, p.modelAnswer, layout, new Map(ids.map((id) => [id, {}])) as Map<string, CanvasImageSource>, LOOK);
      expect(texts).toEqual(expect.arrayContaining(['VPC', 'パブリックサブネット', 'プライベートサブネット']));
      if (p === ec) {
        expect(texts).not.toContain('NAT');
        expect(texts).not.toContain('IGW');
      } else {
        expect(texts).toEqual(expect.arrayContaining(['NAT', 'IGW']));
      }
      expect(images).toHaveLength(ids.length);
    }
  });

  it('描けるアイコンが無ければ、保存できない', () => {
    expect(canSave({ nodes: [], edges: [] })).toBe(false);
    expect(canSave({ nodes: [node('x', 'no-such-service', 0, 0)], edges: [] })).toBe(false);
    expect(canSave(diagram)).toBe(true);
  });

  it('大きな図は、スマホの canvas の上限に収まるまで細かさを下げる', () => {
    expect(pictureScale(640, 400)).toBe(2);
    for (const [w, h] of [[6000, 5000], [20000, 200]]) {
      const s = pictureScale(w, h);
      expect(w * s * h * s).toBeLessThanOrEqual(16_000_001);
      expect(Math.max(w, h) * s).toBeLessThanOrEqual(8192);
    }
  });
});

describe('文を幅に収める', () => {
  it('どの行も幅を超えず、文字は減らない', () => {
    const text = 'とても長い題名のお題で、CloudFrontとS3を使う（例）。'.repeat(4) + 'a'.repeat(80);
    const lines = wrap(text, 240, measure);
    for (const l of lines) {
      expect(measure(l)).toBeLessThanOrEqual(240);
      expect(l).not.toMatch(/^[、。）」]/);
    }
    expect(lines.join('')).toBe(text);
  });

  it('英単語の途中では分けない', () => {
    expect(wrap('AWS Icons for PlantUML', 60, measure)).toEqual(['AWS Icons', 'for', 'PlantUML']);
  });
});

it('ファイル名に使えない文字を除く', () => {
  expect(fileName('企業の静的Webサイト')).toBe('企業の静的Webサイト.png');
  expect(fileName('../a/b:c')).toBe('a b c.png');
  expect(fileName('???')).toBe('構成図.png');
  expect([...fileName('あ'.repeat(200))]).toHaveLength(64);
});
