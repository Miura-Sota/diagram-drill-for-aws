import { describe, expect, it } from 'vitest';
import { graphOf } from './build';
import { canCheck, CUSTOM_CHECKS, CUSTOM_LIMITS, parseCustomProblem, servicesToAdd, splitRequirements, toPracticeProblem } from './customProblem';
import { findProblem } from './problems';
import { evaluateRule, matches, scoreDiagram } from './scoring';
import { SERVICES } from './services';
import type { Diagram, NodeSelector } from './types';

const CHECKS = CUSTOM_CHECKS.flatMap((g) => g.checks);
const check = (id: string) => CHECKS.find((c) => c.id === id)!;
const passes = (d: Diagram, id: string) => evaluateRule(d, check(id).rule);
const ALL = SERVICES.map((s) => s.id);

/** VPCの中のWebシステム。at は、アイコンを入れる枠を変えたいとき（null は、どの枠にも入れない） */
function vpcWeb(extra: [string, string][] = [], at: Record<string, string | null> = {}): Diagram {
  const nodes: [string, string, string[]?, string?][] = [
    ['region', 'region'], ['vpc', 'vpc', [], 'region'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'],
    ['u', 'user'], ['staff', 'user'], ['vpn', 'vpn'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['app', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'],
    ['vpce', 'vpce', [], 'vpc'], ['s3', 's3', [], 'region'], ['sec', 'secrets', [], 'region'], ['kms', 'kms', [], 'region'],
  ];
  return graphOf(
    nodes.map(([id, service, options, frame]) => [id, service, options, id in at ? at[id] ?? undefined : frame]),
    [['u', 'igw'], ['igw', 'alb'], ['alb', 'app'], ['app', 'db'], ['app', 'nat'], ['nat', 'igw'], ['app', 'vpce'], ['vpce', 's3'], ['vpce', 'sec'], ['s3', 'kms'], ...extra],
  );
}

/** 社内のサーバーと、AWSをつなぐ */
function office(extra: [string, string][] = []): Diagram {
  return graphOf(
    [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['o', 'onprem'], ['vpn', 'vpn'], ['tgw', 'tgw'], ['app', 'ecs', [], 'pri'], ['db', 'aurora', [], 'pri'], ['ds', 'datasync'], ['s3', 's3']],
    [['o', 'vpn'], ['vpn', 'tgw'], ['tgw', 'app'], ['app', 'db'], ['o', 'ds'], ['ds', 's3'], ...extra],
  );
}

/** 通知サービスから、キューに配る図。q は通知サービスから届くキュー、extra は足す矢印。dlq はデッドレターキューのアイコン、w は後の処理 */
const fanout = (queues: string[], extra: [string, string][], publisher = 'sns') =>
  graphOf(
    [['u', 'user'], ['f', 'lambda'], ['t', publisher], ['t2', 'sns'], ['w1', 'lambda'], ['w2', 'lambda'], ...['q1', 'q2', 'dlq', 'dlq2'].map((id): [string, string] => [id, 'sqs'])],
    [['u', 'f'], ['f', 't'], ...queues.map((q): [string, string] => ['t', q]), ...extra],
  );

/** 項目ごとの、満たす図。書いた項目がすべて合格すること */
const GOOD: [string[], Diagram][] = [
  [
    ['dns', 'cdn', 'no-public-storage', 'waf', 'waf-only', 'auth', 'lb', 'lb-only', 'autoscaling', 'compute-az', 'managed', 'rdb', 'db-private', 'db-az', 'replica', 'db-backup', 'cache', 'versioning', 'lifecycle'],
    graphOf(
      [['u', 'user'], ['dns', 'route53'], ['auth', 'cognito'], ['waf', 'waf'], ['cf', 'cloudfront'], ['s3', 's3', ['versioning', 'lifecycle']], ['alb', 'alb'], ['app', 'ecs', ['autoScaling', 'multiAz']], ['db', 'aurora', ['multiAz', 'readReplica', 'backup']], ['cache', 'elasticache']],
      [['u', 'dns'], ['u', 'auth'], ['u', 'waf'], ['waf', 'cf'], ['cf', 's3'], ['cf', 'alb'], ['alb', 'app'], ['app', 'db'], ['app', 'cache']],
    ),
  ],
  [
    ['api', 'throttling', 'managed', 'nosql', 'db-private', 'db-backup', 'storage', 'no-public-storage', 'queue', 'dlq', 'fanout', 'notify', 'monitor', 'alarm'],
    graphOf(
      [['u', 'user'], ['api', 'apigw', ['throttling']], ['f', 'lambda'], ['db', 'dynamodb', ['pitr']], ['s3', 's3'], ['t', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['w', 'lambda'], ['cw', 'cloudwatch', ['alarm']], ['t2', 'sns'], ['staff', 'user']],
      [['u', 'api'], ['api', 'f'], ['f', 'db'], ['f', 's3'], ['f', 't'], ['t', 'q1'], ['t', 'q2'], ['q1', 'w'], ['q2', 'w'], ['w', 'cw'], ['cw', 't2'], ['t2', 'staff']],
    ),
  ],
  [['schedule', 'managed', 'nosql', 'storage'], graphOf([['e', 'eventbridge'], ['f', 'lambda'], ['db', 'dynamodb'], ['s3', 's3']], [['e', 'f'], ['f', 'db'], ['f', 's3']])],
  [['stream', 'storage'], graphOf([['d', 'device'], ['k', 'kinesis'], ['fh', 'firehose'], ['s3', 's3']], [['d', 'k'], ['k', 'fh'], ['fh', 's3']])],
  [['region', 'subnets', 'igw', 'lb-public', 'server-private', 'db-subnet', 'outside-vpc', 'nat', 'nat-place', 'endpoint', 'secrets', 'encryption-key'], vpcWeb()],
  // サブネットに置かない（リージョナル）NATゲートウェイ
  [['nat', 'nat-place', 'server-private'], vpcWeb([], { nat: 'vpc' })],
  // 社員はVPN、社外の人はインターネットから
  [['igw', 'site-link'], vpcWeb([['staff', 'vpn'], ['vpn', 'alb']])],
  [['site-link', 'site-link-only', 'transit', 'data-transfer', 'db-subnet'], office()],
  // 社員をユーザーで描く。Transit Gateway は使わない
  [['site-link', 'site-link-only'], graphOf([['u', 'user'], ['dx', 'dx'], ['app', 'ec2'], ['db', 'rds']], [['u', 'dx'], ['dx', 'app'], ['app', 'db']])],
  // AWS の処理から、社内のサーバーを呼ぶ
  [['site-link'], graphOf([['e', 'eventbridge'], ['f', 'lambda'], ['vpn', 'vpn'], ['o', 'onprem']], [['e', 'f'], ['f', 'vpn'], ['vpn', 'o']])],
  // VPCどうしだけをつなぐ
  [['transit', 'spot'], graphOf([['a', 'vpc'], ['b', 'vpc'], ['e', 'eventbridge'], ['app', 'spot', [], 'a'], ['tgw', 'tgw'], ['db', 'rds', [], 'b']], [['e', 'app'], ['app', 'tgw'], ['tgw', 'db']])],
  [['etl', 'query', 'warehouse'], graphOf([['raw', 's3'], ['g', 'glue'], ['out', 's3'], ['q', 'athena'], ['r', 'redshift'], ['u', 'user']], [['raw', 'g'], ['g', 'out'], ['g', 'r'], ['u', 'q'], ['q', 'out']])],
  // 1つのS3を読み書きし、データの流れる向きで描く
  [['etl', 'query'], graphOf([['s3', 's3'], ['g', 'glue'], ['q', 'athena'], ['u', 'user']], [['s3', 'g'], ['g', 's3'], ['s3', 'q'], ['q', 'u']])],
  [['warehouse', 'secrets', 'encryption-key'], graphOf([['e', 'eventbridge'], ['f', 'lambda'], ['r', 'redshift'], ['sec', 'secrets'], ['k', 'kms']], [['e', 'f'], ['f', 'r'], ['f', 'sec'], ['r', 'k']])],
];

describe('自分のお題の採点項目', () => {
  it('ID と言葉が重ならない', () => {
    expect(new Set(CHECKS.map((c) => c.id)).size).toBe(CHECKS.length);
    expect(new Set(CHECKS.map((c) => c.label)).size).toBe(CHECKS.length);
  });

  it('どの項目にも、満たす図がある', () => {
    for (const [ids, d] of GOOD) expect(ids.filter((id) => !passes(d, id))).toEqual([]);
    expect(CHECKS.map((c) => c.id).filter((id) => !GOOD.some(([ids]) => ids.includes(id)))).toEqual([]);
  });

  it('どのサービスにも、採点に使う項目がある', () => {
    const selectors: NodeSelector[] = [];
    JSON.stringify(CHECKS.map((c) => c.rule), (_, v) => {
      if (v && typeof v === 'object' && ('role' in v || 'service' in v)) selectors.push(v);
      return v;
    });
    const nodes = graphOf(ALL.map((id) => [id, id]), []).nodes;
    expect(nodes.filter((n) => !selectors.some((sel) => matches(n, sel))).map((n) => n.id)).toEqual([]);
  });

  it('項目と理由に、初心者に伝わりにくい「コンピュート」を使わない', () => {
    expect(CHECKS.filter((c) => (c.label + c.hint).includes('コンピュート')).map((c) => c.id)).toEqual([]);
  });

  it('白紙や、矢印のない図では、どの項目も合格しない', () => {
    for (const d of [graphOf([], []), ...GOOD.map(([, g]) => ({ ...g, edges: [] }))]) {
      expect(CHECKS.filter((c) => evaluateRule(d, c.rule)).map((c) => c.id)).toEqual([]);
    }
  });

  it('迂回路があると合格しない', () => {
    const web = (extra: [string, string][]) =>
      graphOf([['u', 'user'], ['waf', 'waf'], ['alb', 'alb'], ['app', 'ec2'], ['db', 'rds'], ['cf', 'cloudfront'], ['s3', 's3']], [['u', 'waf'], ['waf', 'alb'], ['alb', 'app'], ['app', 'db'], ['waf', 'cf'], ['cf', 's3'], ...extra]);
    const ids = ['waf-only', 'lb-only', 'db-private', 'no-public-storage'];
    const failed = (extra: [string, string][]) => ids.filter((id) => !passes(web(extra), id));
    expect(failed([])).toEqual([]);
    expect(failed([['u', 'alb']])).toEqual(['waf-only']);
    expect(failed([['waf', 'app']])).toEqual(['lb-only']);
    expect(failed([['alb', 'db']])).toEqual(['db-private']);
    expect(failed([['u', 's3']])).toEqual(['waf-only', 'no-public-storage']);
  });

  const NETWORK = ['region', 'subnets', 'igw', 'lb-public', 'server-private', 'db-subnet', 'outside-vpc', 'nat', 'nat-place', 'endpoint'];
  it.each<[string, Diagram, string[]]>([
    ['VPCがリージョンの外', vpcWeb([], { vpc: null }), ['region']],
    ['プライベートサブネットがVPCの外（サーバーも外になる）', vpcWeb([], { pri: 'region' }), ['region', 'subnets']],
    ['ロードバランサーがプライベート', vpcWeb([], { alb: 'pri' }), ['lb-public']],
    ['サーバーがパブリック', vpcWeb([], { app: 'pub' }), ['server-private']],
    ['DBがパブリック', vpcWeb([], { db: 'pub' }), ['db-subnet']],
    ['S3がVPCの中', vpcWeb([], { s3: 'vpc' }), ['outside-vpc']],
    ['NATがプライベート', vpcWeb([], { nat: 'pri' }), ['nat-place']],
    ['インターネットゲートウェイを通らない', vpcWeb([['u', 'alb']]), ['igw']],
    ['NATを通らずに外へ出る', vpcWeb([['app', 'igw']]), ['nat']],
    ['エンドポイントを通らずにS3へつなぐ', vpcWeb([['app', 's3']]), ['endpoint']],
    ['NATからS3へつなぐ', vpcWeb([['nat', 's3']]), ['endpoint']],
  ])('ネットワーク: %s', (_, d, failed) => {
    expect(NETWORK.filter((id) => !passes(d, id))).toEqual(failed);
  });

  it('サブネット: 両方が、処理を置いた1つのVPCの中にないと合格しない', () => {
    const two = (frames: [string, string, string[]?, string?][], app: string | undefined) =>
      graphOf([['r', 'region'], ['a', 'vpc', [], 'r'], ['b', 'vpc', [], 'r'], ...frames, ['u', 'user'], ['app', 'ec2', [], app]], [['u', 'app']]);
    const both: [string, string, string[]?, string?][] = [['pub', 'public-subnet', [], 'a'], ['pri', 'private-subnet', [], 'a']];
    expect(passes(two(both, 'pri'), 'subnets')).toBe(true);
    expect(passes(two([['pub', 'public-subnet', [], 'a'], ['pri', 'private-subnet', [], 'b']], 'pri'), 'subnets')).toBe(false);
    expect(passes(two(both, 'b'), 'subnets')).toBe(false);
    expect(['region', 'subnets'].filter((id) => passes(two(both, undefined), id))).toEqual([]);
  });

  it('社内との接続: VPNやTransit Gatewayを通らない道があると合格しない', () => {
    const failed = (d: Diagram) => ['site-link', 'site-link-only', 'transit', 'data-transfer'].filter((id) => !passes(d, id));
    expect(failed(office())).toEqual([]);
    expect(failed(office([['o', 'app']]))).toEqual(['site-link-only']);
    expect(failed(office([['vpn', 'app']]))).toEqual(['transit']);
    // VPCどうしの接続も同じ。同じVPCの中は、直接つないでよい
    const vpcs = (extra: [string, string][], framed = true) =>
      graphOf(
        [['a', 'vpc'], ['b', 'vpc'], ['e', 'eventbridge'], ['app', 'ec2', [], framed ? 'a' : undefined], ['own', 'rds', [], framed ? 'a' : undefined], ['tgw', 'tgw'], ['api', 'ec2', [], framed ? 'b' : undefined], ['db', 'rds', [], framed ? 'b' : undefined]],
        [['e', 'app'], ['app', 'tgw'], ['tgw', 'api'], ['api', 'db'], ...extra],
      );
    for (const framed of [true, false]) {
      expect(passes(vpcs([['app', 'own']], framed), 'transit')).toBe(true);
      expect(passes(vpcs([['app', 'api']], framed), 'transit')).toBe(false);
      // Transit Gateway の先で、別の処理を挟んだ相手
      expect(passes(vpcs([['app', 'db']], framed), 'transit')).toBe(false);
    }
    // 社内と両方向につなぐ図。サーバーからDBへの矢印は迂回ではない
    expect(passes(office([['app', 'tgw'], ['tgw', 'vpn'], ['vpn', 'o']]), 'transit')).toBe(true);
    expect(passes(graphOf([['o', 'onprem'], ['vpn', 'vpn'], ['tgw', 'tgw'], ['app', 'ec2'], ['db', 'rds']], [['o', 'vpn'], ['vpn', 'tgw'], ['tgw', 'app'], ['app', 'db'], ['app', 'tgw'], ['tgw', 'vpn']]), 'transit')).toBe(true);
    // 社内のサーバーではなく、AWSの処理からデータを移している
    expect(passes(graphOf([['e', 'eventbridge'], ['f', 'lambda'], ['ds', 'datasync'], ['s3', 's3'], ['o', 'onprem']], [['e', 'f'], ['f', 'ds'], ['ds', 's3']]), 'data-transfer')).toBe(false);
  });

  it('エンドポイント: Lambdaは、VPCの外で動くことが多いので、直接つないでも通してもこの項目には関わらない', () => {
    const web = vpcWeb();
    const f = graphOf([['f', 'lambda']], []).nodes;
    expect(passes({ nodes: [...web.nodes, ...f], edges: [...web.edges, { id: 'x', from: 'alb', to: 'f' }, { id: 'y', from: 'f', to: 's3' }] }, 'endpoint')).toBe(true);
    const lambda = graphOf([['u', 'user'], ['f', 'lambda'], ['v', 'vpce'], ['s3', 's3']], [['u', 'f'], ['f', 'v'], ['v', 's3']]);
    expect(passes(lambda, 'endpoint')).toBe(false);
    expect(canCheck(check('endpoint').rule, ['user', 'lambda', 'vpce', 's3'])).toBe(false);
    expect(canCheck(check('endpoint').rule, ['user', 'ec2', 'vpce', 's3'])).toBe(true);
    expect(canCheck(check('etl').rule, ['user', 'glue'])).toBe(false);
  });

  it('鍵と分析: 入口やデータとつながっていない飾りでは合格しない', () => {
    const d = graphOf(
      [['u', 'user'], ['f', 'lambda'], ['sec', 'secrets'], ['k', 'kms'], ['s3', 's3'], ['g', 'glue'], ['q', 'athena'], ['r', 'redshift'], ['sp', 'spot']],
      [['f', 'sec'], ['s3', 'k'], ['g', 'r'], ['q', 's3'], ['u', 'r']],
    );
    expect(['secrets', 'encryption-key', 'etl', 'query', 'warehouse', 'spot'].filter((id) => passes(d, id))).toEqual([]);
    // 入る矢印と出る矢印が、別々のアイコンに付いている
    const split = graphOf([['s3', 's3'], ['g1', 'glue'], ['g2', 'glue'], ['out', 's3'], ['u', 'user'], ['q1', 'athena'], ['q2', 'athena']], [['s3', 'g1'], ['g2', 'out'], ['u', 'q1'], ['q2', 's3']]);
    expect(['etl', 'query'].filter((id) => passes(split, id))).toEqual([]);
    // 利用者が鍵やシークレットを直接使う
    const direct = graphOf([['u', 'user'], ['sec', 'secrets'], ['k', 'kms']], [['u', 'sec'], ['u', 'k']]);
    expect(['secrets', 'encryption-key'].filter((id) => passes(direct, id))).toEqual([]);
  });

  it('2つのキューに配る: デッドレターキューや、数珠つなぎのキューは、配った先に数えない', () => {
    const two = ['q1', 'q2'];
    const good: [string, Diagram][] = [
      ['そのまま', fanout(two, [])],
      ['イベントバスで配る', fanout(two, [], 'eventbridge')],
      ['それぞれにデッドレターキュー', fanout(two, [['q1', 'dlq'], ['q2', 'dlq2']])],
      ['デッドレターキューを共有', fanout(two, [['q1', 'dlq'], ['q2', 'dlq']])],
      ['デッドレターキューから元のキューへ戻す', fanout(two, [['q1', 'dlq'], ['dlq', 'q1']])],
      ['後の処理から、自分のキューへ送り直す', fanout(two, [['q1', 'w1'], ['w1', 'q1'], ['q2', 'w2']])],
      ['後の処理から、もう片方のキューにも送る', fanout(two, [['q1', 'w1'], ['w1', 'q2'], ['q2', 'w2']])],
    ];
    for (const [name, d] of good) expect(passes(d, 'fanout'), name).toBe(true);
    const bad: [string, Diagram][] = [
      ['1つだけ', fanout(['q1'], [['q1', 'w1']])],
      ['デッドレターキューのアイコンだけが2つ目', fanout(['q1'], [['q1', 'dlq'], ['q1', 'w1']])],
      ['処理を挟んだ数珠つなぎ', fanout(['q1'], [['q1', 'w1'], ['w1', 'q2'], ['q2', 'w2']])],
    ];
    for (const [name, d] of bad) expect(passes(d, 'fanout'), name).toBe(false);
  });

  it('途中からは描けていて、入口からの矢印だけがないときは、そのことを理由に出す', () => {
    const hint = (id: string, nodes: [string, string, string[]?][], edges: [string, string][]) => scoreDiagram(graphOf(nodes, edges), [check(id)]).results[0]!.hint;
    const loose = (name: string) => `「${name}」から先は描けていますが、入口（ユーザーなど）から矢印がつながっていません`;
    const two: [string, string][] = [['u', 'user'], ['t', 'sns'], ['q1', 'sqs'], ['q2', 'sqs']];
    expect(hint('fanout', two, [['t', 'q1'], ['t', 'q2']])).toBe(loose('Amazon SNS'));
    // ユーザーを置いていないとき
    expect(hint('fanout', two.slice(1), [['t', 'q1'], ['t', 'q2']])).toBe(loose('Amazon SNS'));
    expect(hint('notify', [['t', 'sns'], ['staff', 'user']], [['t', 'staff']])).toBe(loose('Amazon SNS'));
    expect(hint('dlq', [['f', 'lambda'], ['q', 'sqs'], ['dead', 'sqs']], [['f', 'q'], ['q', 'dead']])).toBe(loose('AWS Lambda'));
    expect(hint('db-backup', [['f', 'lambda'], ['db', 'rds', ['backup']]], [['f', 'db']])).toBe(loose('AWS Lambda'));
    // 入口からつないでも合格しない図には、その項目の理由を出す
    expect(hint('fanout', two, [['t', 'q1']])).toBe(check('fanout').hint);
    expect(hint('fanout', two, [['u', 't'], ['t', 'q1']])).toBe(check('fanout').hint);
    expect(hint('fanout', two, [])).toBe(check('fanout').hint);
  });

  it('すべてのキューに退避先があり、通知先が利用者と別でないと合格しない', () => {
    expect(passes(graphOf([['u', 'user'], ['a', 'sqs', ['dlq']], ['b', 'sqs']], [['u', 'a'], ['u', 'b']]), 'dlq')).toBe(false);
    expect(passes(graphOf([['u', 'user'], ['a', 'sqs'], ['dead', 'sqs']], [['u', 'a'], ['a', 'dead']]), 'dlq')).toBe(true);
    expect(passes(graphOf([['u', 'user'], ['t', 'sns']], [['u', 't'], ['t', 'u']]), 'notify')).toBe(false);
  });
});

describe('canCheck', () => {
  it('満たす図のサービスだけで選べ、サービスが足りなければ選べない', () => {
    for (const [ids, d] of GOOD) {
      const palette = d.nodes.map((n) => n.serviceId);
      expect(ids.filter((id) => !canCheck(check(id).rule, palette))).toEqual([]);
    }
    expect(CHECKS.filter((c) => !canCheck(c.rule, ALL))).toEqual([]);
    expect(CHECKS.filter((c) => canCheck(c.rule, ['user']) || canCheck(c.rule, []))).toEqual([]);
  });

  it('そのオプションを持つサービスがあるときだけ選べる', () => {
    expect(canCheck(check('autoscaling').rule, ['user', 'lambda'])).toBe(false);
    // 禁止する矢印の始点（VPNなど）がなくても、通る経路を描ければ選べる
    expect(canCheck(check('transit').rule, ['user', 'ec2', 'tgw', 'rds'])).toBe(true);
    expect(passes(graphOf([['u', 'user'], ['app', 'ec2'], ['tgw', 'tgw'], ['db', 'rds']], [['u', 'app'], ['app', 'tgw'], ['tgw', 'db']]), 'transit')).toBe(true);
    expect(canCheck(check('transit').rule, ['user', 'ec2', 'rds'])).toBe(false);
    expect(canCheck(check('autoscaling').rule, ['user', 'lambda', 'ec2'])).toBe(true);
    expect(canCheck(check('db-backup').rule, ['user', 'dynamodb'])).toBe(true);
  });
});

describe('servicesToAdd', () => {
  const some = (palette: string[]) => CHECKS.some((c) => canCheck(c.rule, palette));

  it('項目が出ない組み合わせに、勧めたどれか1つ（とユーザー）を足すと、項目が出る', () => {
    const pairs = ALL.flatMap((a, i) => ALL.slice(i).map((b) => [...new Set([a, b])]));
    for (const palette of [[], ...pairs, ['user', 'vpc', 'public-subnet', 'private-subnet', 'igw', 'glue', 'athena']].filter((p) => !some(p))) {
      const add = servicesToAdd(palette);
      expect(add.length, palette.join()).toBeGreaterThan(0);
      expect(add.filter((s) => !some([...palette, 'user', s.id])), palette.join()).toEqual([]);
    }
  });

  it('Issue #111 の組み合わせで、項目が出る', () => {
    expect(some(['user', 'vpc', 'public-subnet', 'private-subnet', 'igw', 'nat', 'glue', 'athena'])).toBe(true);
  });
});

describe('parseCustomProblem', () => {
  const valid = { id: 'my-abc1', title: '社内Wiki', scenario: '', requirements: ['止めたくない'], palette: ['user', 'alb', 'ec2'], checks: ['lb'] };

  it('正しいお題はそのまま読み、採点できる形にする', () => {
    expect(parseCustomProblem(valid)).toEqual(valid);
    const p = toPracticeProblem(parseCustomProblem(valid)!);
    const d = graphOf([['u', 'user'], ['a', 'alb'], ['e', 'ec2']], [['u', 'a'], ['a', 'e']]);
    expect(scoreDiagram(d, p.checks).score).toBe(100);
    expect(scoreDiagram({ ...d, edges: [] }, p.checks).score).toBe(0);
  });

  it('知らないサービスと項目、サービスが足りない項目を落とす', () => {
    const p = parseCustomProblem({ ...valid, palette: ['ec2', 'alb', 'user', 'user', 'constructor', 1], checks: ['rdb', 'lb', 'lb', '__proto__', null] });
    expect(p).toEqual(valid);
  });

  it('長すぎる文と多すぎる要件は切る', () => {
    const p = parseCustomProblem({ ...valid, title: 'あ'.repeat(500), requirements: [...Array(50).keys()].map(String) })!;
    expect(p.title).toHaveLength(CUSTOM_LIMITS.title);
    expect(p.requirements).toHaveLength(CUSTOM_LIMITS.requirements);
  });

  it.each([
    ['null', null],
    ['配列', []],
    ['id が用意されたお題と同じ形', { ...valid, id: 'static-site' }],
    ['id に記号', { ...valid, id: 'my-a/b' }],
    ['題名が空白だけ', { ...valid, title: ' 　' }],
    ['要件なし', { ...valid, requirements: [] }],
    ['要件が配列でない', { ...valid, requirements: '止めたくない' }],
    ['採点できる項目なし', { ...valid, checks: ['rdb'] }],
    ['項目が足りない', { id: 'my-1' }],
  ])('%s は null', (_, input) => {
    expect(parseCustomProblem(input)).toBeNull();
  });

  it('id は用意されたお題を指さない', () => {
    expect(findProblem(valid.id)).toBeUndefined();
  });
});

describe('splitRequirements', () => {
  it('空行と重複、行頭の記号を落とす', () => {
    expect(splitRequirements('・速くしたい\r\n\n  - 安くしたい \n速くしたい\n-1℃で保管する')).toEqual(['速くしたい', '安くしたい', '-1℃で保管する']);
  });
});
