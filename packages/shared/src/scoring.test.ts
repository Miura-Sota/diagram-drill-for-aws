import { describe, expect, it } from 'vitest';
import { graphOf } from './build';
import { evaluateRule, hasPath, scoreDiagram } from './scoring';
import { contentsOf, frameAround } from './frames';
import { normalizeDiagram } from './normalize';
import { findService } from './services';
import type { CheckRule } from './types';

describe('hasPath', () => {
  const d = graphOf(
    [['u', 'user'], ['cf', 'cloudfront'], ['alb', 'alb'], ['ec2', 'ec2'], ['db', 'rds']],
    [['u', 'cf'], ['cf', 'alb'], ['alb', 'ec2'], ['ec2', 'db']],
  );

  it('間に何が挟まっても到達できればOK', () => {
    expect(hasPath(d, { role: 'client' }, { role: 'rdb' })).toBe(true);
    expect(hasPath(d, { role: 'client' }, { role: 'rdb' }, [{ role: 'load-balancer' }])).toBe(true);
  });

  it('via は順序どおりに経由する', () => {
    expect(hasPath(d, { role: 'client' }, { role: 'rdb' }, [{ role: 'cdn' }, { role: 'load-balancer' }])).toBe(true);
    expect(hasPath(d, { role: 'client' }, { role: 'rdb' }, [{ role: 'load-balancer' }, { role: 'cdn' }])).toBe(false);
  });

  it('1つのノードで複数の via を満たさない（CloudFront は cdn と cache を兼ねない）', () => {
    expect(hasPath(d, { role: 'client' }, { role: 'rdb' }, [{ role: 'cdn' }, { role: 'cache' }])).toBe(false);
  });

  it('終点は via に数えない', () => {
    const d2 = graphOf([['u', 'user'], ['cf', 'cloudfront']], [['u', 'cf']]);
    expect(hasPath(d2, { role: 'client' }, { role: 'cache' }, [{ role: 'cdn' }])).toBe(false);
  });

  it('矢印の向きを考慮する', () => {
    const d2 = graphOf([['u', 'user'], ['alb', 'alb']], [['alb', 'u']]);
    expect(hasPath(d2, { role: 'client' }, { role: 'load-balancer' })).toBe(false);
  });

  it('自己ループ（始点に戻る）は経路とみなさない', () => {
    const loop = graphOf([['fn', 'lambda'], ['q', 'sqs']], [['fn', 'q'], ['q', 'fn']]);
    expect(hasPath(loop, { role: 'compute' }, { role: 'compute' }, [{ role: 'queue' }])).toBe(false);
  });

  it('経由に使ったノードは終点にできない（入口から辿っても自己ループは不可）', () => {
    const loop = graphOf([['u', 'user'], ['fn', 'lambda'], ['q', 'sqs']], [['u', 'fn'], ['fn', 'q'], ['q', 'fn']]);
    expect(hasPath(loop, { role: 'client' }, { role: 'compute' }, [{ role: 'compute' }, { role: 'queue' }])).toBe(false);
    const ok = graphOf([['u', 'user'], ['fn', 'lambda'], ['q', 'sqs'], ['w', 'lambda']], [['u', 'fn'], ['fn', 'q'], ['q', 'w']]);
    expect(hasPath(ok, { role: 'client' }, { role: 'compute' }, [{ role: 'compute' }, { role: 'queue' }])).toBe(true);
  });

  it('閉路があっても止まる', () => {
    const cyc = graphOf([['a', 'ec2'], ['b', 'alb'], ['c', 'rds']], [['a', 'b'], ['b', 'a']]);
    expect(hasPath(cyc, { role: 'compute' }, { role: 'rdb' })).toBe(false);
  });

  it('存在しないノードへの矢印や未知のサービスでも落ちない', () => {
    const broken = {
      nodes: [...graphOf([['u', 'user']], []).nodes, { id: 'x', serviceId: 'constructor', x: 0, y: 0, w: 1, h: 1, options: {} }],
      edges: [{ id: 'e', from: 'u', to: 'zzz' }, { id: 'f', from: 'u', to: 'x' }],
    };
    expect(hasPath(broken, { role: 'client' }, { role: 'compute' })).toBe(false);
  });
});

describe('ルール', () => {
  it('option は経路につながったノードのものだけ数える', () => {
    const d = graphOf([['u', 'user'], ['ec2', 'ec2'], ['ecs', 'ecs', ['autoScaling']]], [['u', 'ec2']]);
    expect(evaluateRule(d, { type: 'option', target: { role: 'compute' }, option: 'autoScaling', from: { role: 'client' } })).toBe(false);
  });

  it('設定は入っているのに経路がないときは、つながっていないことを理由に出す', () => {
    const check = { id: 'v', label: 'v', hint: 'バージョニングが有効になっていません', rule: { type: 'option', target: { role: 'object-storage' }, option: 'versioning', from: { role: 'client' } } } as const;
    const hint = (options: string[], edges: [string, string][]) =>
      scoreDiagram(graphOf([['u', 'user'], ['s3', 's3', options]], edges), [check]).results[0].hint;
    expect(hint(['versioning'], [])).toContain('矢印がつながっていません');
    expect(hint([], [])).toBe(check.hint);
    expect(hint([], [['u', 's3']])).toBe(check.hint);
    expect(hint(['versioning'], [['u', 's3']])).toBeUndefined();
  });

  it('option の all は到達できる対象すべてに求める', () => {
    const rule = { type: 'option', target: { role: 'queue' }, option: 'dlq', from: { role: 'client' }, all: true } as const;
    const some = graphOf([['u', 'user'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs']], [['u', 'q1'], ['u', 'q2']]);
    const every = graphOf([['u', 'user'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs']], [['u', 'q1'], ['u', 'q2']]);
    const none = graphOf([['u', 'user'], ['q', 'sqs', ['dlq']]], []);
    expect(evaluateRule(some, rule)).toBe(false);
    expect(evaluateRule(every, rule)).toBe(true); // 孤立した q3 は対象外
    expect(evaluateRule(none, rule)).toBe(false); // 対象が無ければ不合格
  });

  it('option の asIcon は、専用のノードを直接つないだものも設定とみなす', () => {
    const rule = { type: 'option', target: { role: 'queue' }, option: 'dlq', from: { role: 'client' }, all: true, asIcon: true } as const;
    const nodes: Parameters<typeof graphOf>[0] = [['u', 'user'], ['a', 'sqs'], ['b', 'sqs'], ['fn', 'lambda']];
    const passes = (edges: [string, string][]) => evaluateRule(graphOf(nodes, edges), rule);
    expect(passes([['u', 'a'], ['a', 'b']])).toBe(true);
    expect(passes([['u', 'a'], ['a', 'b'], ['b', 'a']])).toBe(true); // 直したあと元のキューへ戻す矢印
    expect(passes([['u', 'a'], ['a', 'a']])).toBe(false);
    expect(passes([['u', 'a'], ['b', 'a']])).toBe(false); // 逆向き
    expect(passes([['u', 'a'], ['u', 'b'], ['a', 'b']])).toBe(false); // b はふだんも使うキュー
    expect(passes([['u', 'a'], ['a', 'fn'], ['fn', 'b']])).toBe(false); // b は次の処理のキュー
    expect(evaluateRule(graphOf(nodes, [['u', 'a'], ['a', 'b']]), { ...rule, asIcon: undefined })).toBe(false);
  });

  it('mustPass は迂回路があると不合格', () => {
    const rule = { type: 'mustPass', from: { role: 'client' }, to: { role: 'compute' }, through: { role: 'waf' } } as const;
    const ok = graphOf([['u', 'user'], ['w', 'waf'], ['alb', 'alb'], ['ec2', 'ec2']], [['u', 'w'], ['w', 'alb'], ['alb', 'ec2']]);
    const bypass = graphOf([['u', 'user'], ['w', 'waf'], ['alb', 'alb'], ['ec2', 'ec2']], [['u', 'w'], ['w', 'ec2'], ['u', 'alb'], ['alb', 'ec2']]);
    expect(evaluateRule(ok, rule)).toBe(true);
    expect(evaluateRule(bypass, rule)).toBe(false);
  });

  it('mustPass は、守る先まで届いていない図では不合格にし、つながっていないことを理由に出す', () => {
    const rule: CheckRule = { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } };
    const nodes: [string, string][] = [['u', 'user'], ['alb', 'alb'], ['ec2', 'ec2'], ['db', 'rds']];
    const check = { id: 'p', label: 'p', hint: '処理を通らずにDBへ届く経路があります', rule };
    const hint = (d: ReturnType<typeof graphOf>, r: CheckRule = rule) => scoreDiagram(d, [{ ...check, rule: r }]).results[0].hint;
    expect(hint(graphOf([], []))).toContain('まだ矢印がつながっていません');
    expect(hint(graphOf(nodes, [['u', 'alb'], ['alb', 'ec2']]))).toContain('まだ矢印がつながっていません');
    expect(hint(graphOf(nodes, [['u', 'alb'], ['alb', 'ec2']]), { type: 'allOf', rules: [rule] })).toContain('まだ矢印がつながっていません');
    expect(hint(graphOf(nodes, [['u', 'alb'], ['alb', 'db']]))).toBe(check.hint);
    expect(hint(graphOf(nodes, [['u', 'alb'], ['alb', 'ec2'], ['ec2', 'db']]))).toBeUndefined();
  });

  it('reachableCount は到達できるノードだけ数える', () => {
    const rule = { type: 'reachableCount', from: { role: 'pubsub' }, target: { role: 'queue' }, min: 2 } as const;
    const one = graphOf([['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs']], [['sns', 'q1']]);
    const two = graphOf([['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs']], [['sns', 'q1'], ['sns', 'q2']]);
    expect(evaluateRule(one, rule)).toBe(false);
    expect(evaluateRule(two, rule)).toBe(true);
  });

  it('reachableCount の reaches は、1つのノードから相手のすべてへ届くものだけ数える', () => {
    const rule: CheckRule = { type: 'reachableCount', from: { role: 'client' }, target: { role: 'cdn' }, min: 1, reaches: [{ role: 'object-storage' }, { role: 'compute' }] };
    const nodes: [string, string][] = [['u', 'user'], ['a', 'cloudfront'], ['b', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ecs', 'ecs']];
    expect(evaluateRule(graphOf(nodes, [['u', 'a'], ['a', 's3'], ['a', 'alb'], ['alb', 'ecs']]), rule)).toBe(true);
    expect(evaluateRule(graphOf(nodes, [['u', 'a'], ['a', 's3'], ['u', 'b'], ['b', 'alb'], ['alb', 'ecs']]), rule)).toBe(false);
    // 両方へ届いても、ユーザーから届かなければ数えない
    expect(evaluateRule(graphOf(nodes, [['a', 's3'], ['a', 'alb'], ['alb', 'ecs']]), rule)).toBe(false);
  });

  it('reachableCount の notReachableFrom は、別の所からも届くノードを数えない（avoiding を通る経路は見ない）', () => {
    const rule = { type: 'reachableCount', from: { role: 'client' }, target: { role: 'object-storage' }, min: 1, notReachableFrom: { from: { role: 'compute' } } } as const;
    const nodes: [string, string][] = [['u', 'user'], ['cf', 'cloudfront'], ['fn', 'lambda'], ['a', 's3'], ['b', 's3']];
    expect(evaluateRule(graphOf(nodes, [['u', 'cf'], ['cf', 'a'], ['u', 'fn'], ['fn', 'b']]), rule)).toBe(true);
    expect(evaluateRule(graphOf(nodes, [['u', 'cf'], ['cf', 'a'], ['u', 'fn'], ['fn', 'a']]), rule)).toBe(false);
    const back = graphOf(nodes, [['u', 'cf'], ['cf', 'a'], ['u', 'fn'], ['fn', 'cf']]);
    expect(evaluateRule(back, rule)).toBe(false);
    expect(evaluateRule(back, { ...rule, notReachableFrom: { from: { role: 'compute' }, avoiding: { role: 'cdn' } } })).toBe(true);
  });

  it('reachableCount の notReachableFrom は、自分から出て自分へ戻る矢印を、別の所から届いたことにしない', () => {
    const rule: CheckRule = { type: 'reachableCount', from: { role: 'client' }, target: { role: 'queue' }, min: 1, notReachableFrom: { from: { role: 'queue' } } };
    const nodes: [string, string][] = [['u', 'user'], ['a', 'sqs'], ['b', 'sqs'], ['fa', 'lambda'], ['fb', 'lambda']];
    expect(evaluateRule(graphOf(nodes, [['u', 'a'], ['a', 'fa'], ['fa', 'a']]), rule)).toBe(true);
    // 2つのキューを回る輪は、どちらも別のキューから届く
    expect(evaluateRule(graphOf(nodes, [['u', 'a'], ['a', 'fa'], ['fa', 'b'], ['b', 'fb'], ['fb', 'a']]), rule)).toBe(false);
  });

  it('allOf はすべてのルールを満たすときだけ合格', () => {
    const d = graphOf([['u', 'user'], ['s3', 's3']], [['u', 's3']]);
    const user = { type: 'exists', target: { role: 'client' } } as const;
    expect(evaluateRule(d, { type: 'allOf', rules: [user, { type: 'exists', target: { role: 'object-storage' } }] })).toBe(true);
    expect(evaluateRule(d, { type: 'allOf', rules: [user, { type: 'exists', target: { role: 'compute' } }] })).toBe(false);
  });

  it('プロトタイプ上の名前のサービスは存在しない扱い', () => {
    expect(findService('constructor')).toBeUndefined();
    expect(findService('__proto__')).toBeUndefined();
    expect(findService('toString')).toBeUndefined();
  });
});

describe('normalizeDiagram', () => {
  const ok = graphOf([['u', 'user'], ['s3', 's3', ['versioning']]], [['u', 's3']]);

  it('正しい図はそのまま通る', () => {
    expect(normalizeDiagram(ok)).toEqual(ok);
  });

  it.each([
    ['null', null],
    ['nodesが配列でない', { nodes: {}, edges: [] }],
    ['未知のサービス', { nodes: [{ ...ok.nodes[0], serviceId: 'constructor' }], edges: [] }],
    ['存在しないノードへの矢印', { nodes: ok.nodes, edges: [{ id: 'e', from: 'u', to: 'zzz' }] }],
    ['ID重複', { nodes: [ok.nodes[0], ok.nodes[0]], edges: [] }],
    ['座標が数値でない', { nodes: [{ ...ok.nodes[0], x: '1' }], edges: [] }],
    ['ノード数超過', { nodes: Array.from({ length: 101 }, (_, i) => ({ ...ok.nodes[0], id: `n${i}` })), edges: [] }],
  ])('%s は null', (_, input) => {
    expect(normalizeDiagram(input)).toBeNull();
  });

  it('未定義のオプション・true以外の値・重複矢印・自己ループは落とす', () => {
    const n = normalizeDiagram({
      nodes: [{ ...ok.nodes[0], options: undefined }, { ...ok.nodes[1], options: { versioning: 'yes', evil: true, lifecycle: true } }],
      edges: [...ok.edges, { id: 'dup', from: 'u', to: 's3' }, { id: 'self', from: 'u', to: 'u' }],
    })!;
    expect(n.nodes[0].options).toEqual({});
    expect(n.nodes[1].options).toEqual({ lifecycle: true });
    expect(n.edges).toHaveLength(1);
  });
});

describe('hasPath の大きな図', () => {
  // 上限いっぱいの図（ノード100・辺300）を密につなぐ
  const big = (lastService: string) => {
    const nodes = Array.from({ length: 100 }, (_, i) => ({
      id: 'n' + i,
      serviceId: i === 0 ? 'user' : i === 99 ? lastService : 'lambda',
      x: 0,
      y: 0,
    }));
    const edges = [];
    for (let i = 0; i < 99 && edges.length < 300; i++)
      for (let j = 1; j <= 3; j++) if (i + j < 100) edges.push({ id: `e${i}-${j}`, from: 'n' + i, to: 'n' + (i + j) });
    for (let i = 1; i < 99 && edges.length < 300; i++) edges.push({ id: `b${i}`, from: 'n' + i, to: 'n1' });
    return { nodes, edges } as Parameters<typeof hasPath>[0];
  };
  const via3 = [{ role: 'compute' }, { role: 'compute' }, { role: 'compute' }] as const;

  it('状態数が上限を超える図は短時間で打ち切り、不合格にする（甘くしない）', () => {
    const t = performance.now();
    expect(hasPath(big('lambda'), { role: 'client' }, { service: 'sns' }, [...via3])).toBe(false);
    expect(hasPath(big('lambda'), { role: 'compute' }, { service: 'sns' }, [...via3])).toBe(false);
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it('衝突しないノードは覚えないので、同じ大きさでも経由が別の役割なら厳密に判定できる', () => {
    const d = big('sns');
    // 経由が compute 1段だけなら状態は少なく、到達できる
    expect(hasPath(d, { role: 'client' }, { service: 'sns' }, [{ role: 'compute' }])).toBe(true);
  });
});

describe('枠と置き場所（placed）', () => {
  const inPrivate: CheckRule = { type: 'placed', target: { role: 'compute' }, in: { role: 'private-subnet' }, from: { role: 'client' } };
  const inVpc: CheckRule = { type: 'placed', target: { role: 'compute' }, in: { role: 'vpc' } };
  const outside: CheckRule = { type: 'placed', target: { role: 'compute' }, in: 'outside' };
  const place = (at?: string) =>
    graphOf([['r', 'region'], ['vpc', 'vpc', [], 'r'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['ec2', 'ec2', [], at]], [['u', 'ec2']]);
  const passed = (at?: string) => [inPrivate, inVpc, outside].map((r) => evaluateRule(place(at), r));

  it('いちばん内側の枠で見る。リージョンの中でも、VPCの外なら外とみなす', () => {
    expect(passed('pri')).toEqual([true, false, false]);
    expect(passed('pub')).toEqual([false, false, false]);
    expect(passed('vpc')).toEqual([false, true, false]);
    expect(passed('r')).toEqual([false, false, true]);
    expect(passed()).toEqual([false, false, true]);
  });

  it('1つでも外にあれば不合格。つながっていないものは、from があれば見ない', () => {
    const d = graphOf([['pri', 'private-subnet'], ['u', 'user'], ['a', 'ec2', [], 'pri'], ['b', 'ec2']], [['u', 'a']]);
    expect(evaluateRule(d, inPrivate)).toBe(true);
    expect(evaluateRule({ ...d, edges: [...d.edges, { id: 'x', from: 'u', to: 'b' }] }, inPrivate)).toBe(false);
  });

  it('つながっていないときと、場所が違うときで、理由を言い分ける', () => {
    const check = { id: 'p', label: 'l', hint: '枠の中にありません', rule: inPrivate };
    const hint = (edges: [string, string][]) => scoreDiagram(graphOf([['u', 'user'], ['ec2', 'ec2']], edges), [check]).results[0]!.hint;
    expect(hint([['u', 'ec2']])).toBe('枠の中にありません');
    expect(hint([])).toContain('まだ矢印がつながっていません');
  });

  it('重なった2つの枠は、小さいほうだけが中に入る', () => {
    const d = graphOf([['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['ec2', 'ec2', [], 'pri']], []);
    const [vpc, pri, ec2] = d.nodes;
    expect(contentsOf(d.nodes, vpc!).map((n) => n.id)).toEqual(['pri', 'ec2']);
    expect(contentsOf(d.nodes, pri!).map((n) => n.id)).toEqual(['ec2']);
    expect(frameAround(d, vpc!)).toBeUndefined();
    expect(frameAround(d, ec2!)?.id).toBe('pri');
  });

  it('枠につないだ矢印は落とす', () => {
    const d = graphOf([['vpc', 'vpc'], ['u', 'user'], ['ec2', 'ec2', [], 'vpc']], [['u', 'vpc'], ['vpc', 'ec2'], ['u', 'ec2']]);
    expect(normalizeDiagram(d)?.edges.map((e) => [e.from, e.to])).toEqual([['u', 'ec2']]);
  });
});
