import { buildDiagram } from './build';
import { matches } from './scoring';
import { SERVICES } from './services';
import type { Check, CheckRule, NodeSelector, Problem } from './types';

// 利用者が自分で作るお題。採点の項目は自由に書けないので、下の一覧から選んでもらう

export interface CustomProblem {
  id: string;
  title: string;
  /** 状況の説明。空でもよい */
  scenario: string;
  requirements: string[];
  /** 使うサービスのID */
  palette: string[];
  /** CUSTOM_CHECKS の id */
  checks: string[];
}

export const CUSTOM_LIMITS = { title: 60, scenario: 400, requirementsText: 1000, requirements: 10 } as const;
/** 1人が保存できる数 */
export const CUSTOM_MAX = 50;
/** アカウントに保存できる1問の大きさ。画面の文字数の上限まで日本語で書いても収まる */
export const CUSTOM_MAX_BYTES = 6 * 1024;

/** 描いて採点するのに要る部分。自分のお題には、難易度・模範解答・理由の質問がない */
export type PracticeProblem = Pick<Problem, 'id' | 'title' | 'scenario' | 'requirements' | 'palette' | 'checks'>;

const CLIENT = { role: 'client' } as const satisfies NodeSelector;
const COMPUTE = { role: 'compute' } as const satisfies NodeSelector;
const STORAGE = { role: 'object-storage' } as const satisfies NodeSelector;
/** 処理の始まり。利用者のほか、機器からの送信や、時刻・出来事での起動も認める */
const ENTRY = { anyOf: [CLIENT, { role: 'device' }, { role: 'event-bus' }] } as const satisfies NodeSelector;
const PUBLISHER = { anyOf: [{ role: 'pubsub' }, { role: 'event-bus' }] } as const satisfies NodeSelector;
/** WAFで守る先。画面のファイルだけのサイトでも使えるようにする */
const PROTECTED = { anyOf: [COMPUTE, { role: 'static-hosting' }] } as const satisfies NodeSelector;

const path = (from: NodeSelector, ...rest: NodeSelector[]): CheckRule => ({ type: 'path', from, via: rest.slice(0, -1), to: rest[rest.length - 1] });
const option = (target: NodeSelector, id: string): CheckRule => ({ type: 'option', target, option: id, from: ENTRY });
/** 迂回路が無いことに加えて、through を通る経路があることも見る */
const only = (from: NodeSelector, through: NodeSelector, to: NodeSelector): CheckRule => ({
  type: 'allOf',
  rules: [path(from, through, to), { type: 'mustPass', from, to, through }],
});

/**
 * 自分のお題で選べる採点項目。ID は保存したお題が参照するので、公開後は変えない・消さない。
 * 1つだけ選ばれても白紙が合格しないよう、どの項目も「つながっていること」を含める
 */
export const CUSTOM_CHECKS: { group: string; checks: Check[] }[] = [
  {
    group: '入口と配信',
    checks: [
      { id: 'dns', label: '利用者がDNSで行き先を調べている', hint: 'ユーザーからDNSサービスへの経路がありません', rule: path(CLIENT, { role: 'dns' }) },
      { id: 'cdn', label: '画面や画像のファイルをCDN経由で配信している', hint: 'ユーザー→CDN→オブジェクトストレージの経路がありません', rule: path(CLIENT, { role: 'cdn' }, STORAGE) },
      {
        id: 'no-public-storage',
        label: 'ストレージを利用者に直接公開していない',
        hint: 'ユーザーからストレージへ直接つながっているか、CDNかアプリを通る経路がありません',
        rule: { type: 'allOf', rules: [path(CLIENT, { anyOf: [{ role: 'cdn' }, COMPUTE] }, STORAGE), { type: 'noDirectEdge', from: CLIENT, to: STORAGE }] },
      },
      { id: 'waf', label: 'WAFを通してからアプリやファイルに届けている', hint: 'ユーザー→WAF→アプリ（またはファイルの置き場所）の経路がありません', rule: path(CLIENT, { role: 'waf' }, PROTECTED) },
      { id: 'waf-only', label: 'WAFを迂回する経路が無い', hint: 'WAFを通らずにアプリやファイルへ届く経路があるか、WAFからの経路がありません', rule: only(CLIENT, { role: 'waf' }, PROTECTED) },
      { id: 'auth', label: '認証サービスでログインしている', hint: 'ユーザーから認証サービスへの経路がありません', rule: path(CLIENT, { role: 'auth' }) },
    ],
  },
  {
    group: 'アプリの処理',
    checks: [
      { id: 'lb', label: 'ロードバランサーからアプリへ振り分けている', hint: 'ユーザー→ロードバランサー→アプリ（EC2など）の経路がありません', rule: path(CLIENT, { role: 'load-balancer' }, COMPUTE) },
      { id: 'lb-only', label: 'アプリへはロードバランサー経由でしか届かない', hint: 'ロードバランサーを通らずにアプリへ届く経路があるか、ロードバランサーからの経路がありません', rule: only(CLIENT, { role: 'load-balancer' }, COMPUTE) },
      { id: 'api', label: 'APIサービスを通して処理を呼んでいる', hint: 'ユーザー→APIサービス→処理（LambdaやEC2など）の経路がありません', rule: path(CLIENT, { role: 'api' }, COMPUTE) },
      { id: 'throttling', label: 'APIの呼びすぎを制限している', hint: 'APIサービスのスロットリングが有効になっていません', rule: option({ role: 'api' }, 'throttling') },
      { id: 'managed', label: 'サーバーを管理しない方法で処理を動かしている', hint: '入口からサーバーレスかコンテナの処理への経路がありません', rule: path(ENTRY, { anyOf: [{ role: 'serverless' }, { role: 'container' }] }) },
      { id: 'autoscaling', label: 'アクセスに合わせて台数を自動で増減する', hint: 'アプリ（EC2など）にAuto Scalingが設定されていません', rule: option(COMPUTE, 'autoScaling') },
      { id: 'compute-az', label: 'アプリを複数AZに配置している', hint: 'アプリ（EC2など）がマルチAZ配置になっていません', rule: option(COMPUTE, 'multiAz') },
    ],
  },
  {
    group: 'データの保存',
    checks: [
      { id: 'rdb', label: 'アプリからリレーショナルDBへ接続している', hint: '入口からアプリ（EC2など）を経由してRDBへ届く経路がありません', rule: path(ENTRY, COMPUTE, { role: 'rdb' }) },
      { id: 'nosql', label: 'アプリからNoSQLへ接続している', hint: '入口からアプリ（EC2など）を経由してNoSQLデータベースへ届く経路がありません', rule: path(ENTRY, COMPUTE, { role: 'nosql' }) },
      { id: 'db-private', label: 'DBにはアプリを通してしかアクセスできない', hint: 'アプリ（EC2など）を通らずにDBへ届く経路があるか、アプリからDBへの経路がありません', rule: only(ENTRY, COMPUTE, { role: 'database' }) },
      { id: 'db-az', label: 'DB障害時に自動で切り替わる', hint: 'RDBのマルチAZが有効になっていません', rule: option({ role: 'rdb' }, 'multiAz') },
      { id: 'replica', label: '読み込みをDBの複製に逃がしている', hint: 'RDBにリードレプリカが設定されていません', rule: option({ role: 'rdb' }, 'readReplica') },
      {
        id: 'db-backup',
        label: 'DBを前の状態に戻せる',
        hint: 'RDBの自動バックアップか、DynamoDBのポイントインタイムリカバリが有効になっていません',
        rule: { type: 'anyOf', rules: [option({ role: 'rdb' }, 'backup'), option({ role: 'nosql' }, 'pitr')] },
      },
      { id: 'cache', label: 'よく読むデータをメモリにキャッシュしている', hint: '入口からアプリ（EC2など）を経由してインメモリキャッシュへ届く経路がありません', rule: path(ENTRY, COMPUTE, { role: 'in-memory-cache' }) },
      {
        id: 'storage',
        label: 'ファイルやデータをオブジェクトストレージに保存している',
        hint: '入口から処理（または配信ストリーム）を経由してオブジェクトストレージへ届く経路がありません',
        rule: path(ENTRY, { anyOf: [COMPUTE, { role: 'stream-delivery' }] }, STORAGE),
      },
      { id: 'versioning', label: 'ファイルの誤削除・上書きから戻せる', hint: 'オブジェクトストレージのバージョニングが有効になっていません', rule: option(STORAGE, 'versioning') },
      { id: 'lifecycle', label: '古いファイルを自動で安い保管先に移す・消す', hint: 'オブジェクトストレージにライフサイクルルールが設定されていません', rule: option(STORAGE, 'lifecycle') },
    ],
  },
  {
    group: '連携・通知・監視',
    checks: [
      { id: 'queue', label: 'キューを挟んで非同期に処理している', hint: '入口→キュー→処理（LambdaやEC2など）の経路がありません', rule: path(ENTRY, { role: 'queue' }, COMPUTE) },
      {
        id: 'dlq',
        label: '失敗したメッセージを退避している',
        hint: 'デッドレターキューが設定されていないキューがあります（すべてのキューに設定しましょう）',
        rule: { type: 'option', target: { role: 'queue' }, option: 'dlq', from: ENTRY, all: true },
      },
      {
        id: 'fanout',
        label: '1つの出来事を2つ以上のキューに配っている',
        hint: '通知サービス（イベントバス）から届くキューが2つ以上ありません。後の処理ごとにキューを分けましょう',
        rule: { type: 'allOf', rules: [path(ENTRY, PUBLISHER, { role: 'queue' }), { type: 'reachableCount', from: PUBLISHER, target: { role: 'queue' }, min: 2 }] },
      },
      { id: 'schedule', label: '決まった時刻や出来事をきっかけに処理を動かしている', hint: 'イベントバス（スケジューラー）から処理（LambdaやEC2など）への経路がありません', rule: path({ role: 'event-bus' }, COMPUTE) },
      { id: 'stream', label: '大量のデータをストリームで受け付けている', hint: 'ユーザーかデバイスからストリーミングサービスへの経路がありません', rule: path({ anyOf: [CLIENT, { role: 'device' }] }, { role: 'stream' }) },
      {
        id: 'notify',
        label: '担当者へ通知している',
        hint: '通知サービスから担当者への経路がありません。担当者のユーザーを、利用者とは別に置いてつなぎましょう',
        rule: path(ENTRY, { role: 'pubsub' }, CLIENT),
      },
      { id: 'monitor', label: '処理のエラーを監視している', hint: '入口から処理（LambdaやEC2など）を経由して監視サービスへ届く経路がありません', rule: path(ENTRY, COMPUTE, { role: 'monitoring' }) },
      { id: 'alarm', label: '異常が起きたらアラームが鳴る', hint: '監視サービスにアラームが設定されていません', rule: option({ role: 'monitoring' }, 'alarm') },
    ],
  },
];

const ALL_CHECKS = CUSTOM_CHECKS.flatMap((g) => g.checks);

/** 選んだサービスだけで満たせる項目か。満たせない項目を選んで、満点が取れないお題になるのを防ぐ */
export function canCheck(rule: CheckRule, palette: string[]): boolean {
  const services = SERVICES.filter((s) => palette.includes(s.id));
  const nodes = buildDiagram(services.map((s) => [s.id, s.id, 0, 0]), []).nodes;
  const has = (...sels: NodeSelector[]) => sels.every((sel) => nodes.some((n) => matches(n, sel)));
  switch (rule.type) {
    case 'exists':
      return has(rule.target);
    case 'option':
      return has(rule.from) && services.some((s, i) => matches(nodes[i], rule.target) && s.options.some((o) => o.id === rule.option));
    case 'path':
      return has(rule.from, rule.to, ...(rule.via ?? []));
    case 'mustPass':
      return has(rule.from, rule.to, rule.through);
    case 'reachableCount':
      return has(rule.from, rule.target);
    case 'noDirectEdge':
      return has(rule.from, rule.to);
    case 'placed':
      return has(rule.target, ...(rule.in === 'outside' ? [] : [rule.in]), ...(rule.from ? [rule.from] : []));
    case 'anyOf':
      return rule.rules.some((r) => canCheck(r, palette));
    case 'allOf':
      return rule.rules.every((r) => canCheck(r, palette));
  }
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** 1行に1つ書いた要件を分ける。貼り付けた箇条書きの「・」や「- 」は落とす */
export const splitRequirements = (text: string): string[] => [
  ...new Set(text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[・•]|[-*]\s)\s*/, '').trim()).filter(Boolean)),
];

/** 自分のお題の id。用意されたお題と重ならない形にする */
const ID = /^my-[a-z0-9]{1,40}$/;
export const isCustomId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

/** 保存されていた（または書き終えた）お題を検証して整える。練習できる形にならなければ null */
export function parseCustomProblem(input: unknown): CustomProblem | null {
  if (typeof input !== 'object' || input === null) return null;
  const v = input as Record<string, unknown>;
  if (!isCustomId(v.id)) return null;
  const title = str(v.title, CUSTOM_LIMITS.title);
  const requirements = [...new Set(list(v.requirements).map((r) => str(r, CUSTOM_LIMITS.requirementsText)).filter(Boolean))].slice(0, CUSTOM_LIMITS.requirements);
  const chosen = list(v.palette);
  const palette = SERVICES.filter((s) => chosen.includes(s.id)).map((s) => s.id);
  const wanted = list(v.checks);
  const checks = ALL_CHECKS.filter((c) => wanted.includes(c.id) && canCheck(c.rule, palette)).map((c) => c.id);
  if (!title || requirements.length === 0 || checks.length === 0) return null;
  return { id: v.id, title, scenario: str(v.scenario, CUSTOM_LIMITS.scenario), requirements, palette, checks };
}

export function toPracticeProblem(p: CustomProblem): PracticeProblem {
  return { ...p, checks: ALL_CHECKS.filter((c) => p.checks.includes(c.id)) };
}
