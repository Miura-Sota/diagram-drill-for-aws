import type { FieldId } from './fields';

/** 役割（ロール）。採点はサービス名ではなく役割で行う */
export type Role =
  | 'client' | 'dns' | 'cdn' | 'cache' | 'waf' | 'load-balancer' | 'api'
  | 'compute' | 'container' | 'serverless' | 'database' | 'rdb' | 'nosql'
  | 'in-memory-cache' | 'object-storage' | 'static-hosting' | 'auth' | 'queue' | 'pubsub'
  | 'monitoring' | 'stream' | 'stream-delivery' | 'event-bus' | 'device'
  | 'internet-gateway' | 'nat' | 'vpc-endpoint' | 'site-link'
  | 'on-premises' | 'transit-gateway' | 'data-transfer' | 'secret-store' | 'encryption-key'
  | 'spot' | 'etl' | 'query' | 'data-warehouse'
  | 'region' | 'vpc' | 'public-subnet' | 'private-subnet';

export interface ServiceOption {
  id: string;
  label: string;
}

export interface ServiceDef {
  id: string;
  name: string;
  short: string;
  category: 'client' | 'network' | 'compute' | 'database' | 'storage' | 'security' | 'integration' | 'management';
  roles: Role[];
  options: ServiceOption[];
  /** 中にアイコンを入れる枠（VPC、サブネットなど）。矢印はつなげない */
  frame?: true;
}

export interface DiagramNode {
  id: string;
  serviceId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  options: Record<string, boolean>;
}

/** 矢印は from→to（リクエストの向き） */
export interface DiagramEdge {
  id: string;
  from: string;
  to: string;
}

export interface Diagram {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

/** ノード指定子: 役割 / サービスID / いずれか */
export type NodeSelector = { role: Role } | { service: string } | { anyOf: NodeSelector[] };

export type CheckRule =
  /** 指定役割のノードが min 個以上ある */
  | { type: 'exists'; target: NodeSelector; min?: number }
  /**
   * from から到達できる（from 自身を含む）target ノードのいずれかで option が有効。
   * 経路につながっていない飾りのノードにオプションを付けても合格しないようにする。
   * all=true なら、到達できる target ノードすべてで有効であること（1つ以上あること）
   * asIcon=true なら、設定の代わりに、専用の target ノードを直接つないだものも有効とみなす（デッドレターキューを別のアイコンで描いた図）。
   * 専用とは、ほかの target からの矢印だけを受けるもの。それ自身の設定は見ない
   */
  | { type: 'option'; target: NodeSelector; option: string; from: NodeSelector; all?: boolean; asIcon?: boolean }
  /** from から to へ矢印をたどって到達できる（via を順に経由）。始点や経由に使ったノードは終点にできない */
  | { type: 'path'; from: NodeSelector; to: NodeSelector; via?: NodeSelector[] }
  /** from から to へ届いていて、そのすべての経路が through を通る（迂回路が無い） */
  | { type: 'mustPass'; from: NodeSelector; to: NodeSelector; through: NodeSelector }
  /**
   * from から到達できる target ノードが min 個以上ある。数えるノードは次の条件で絞れる
   * - stopAt: from からたどるとき、この条件に合うノードの先は見ない（キューの先にあるキューを数えない、など）
   * - reaches: その1つのノードから、並べた相手のすべてへ到達できる（同じ入口から両方へ届く、など）
   * - notReachableFrom: 別の所（from）からは到達できない。自分から出て自分へ戻る経路は、別の所からとみなさない。avoiding を書くと、そのノードを通る経路は見ない。
   *   ownIcons=true なら、数えるノードが自分から直接つないだ専用のノード（option の asIcon と同じもの）を通る経路も見ない（デッドレターキューから元のキューへ戻す矢印）。
   *   その専用のノードを通らないと from から届かないものは、数えない
   */
  | {
      type: 'reachableCount';
      from: NodeSelector;
      target: NodeSelector;
      min: number;
      stopAt?: NodeSelector;
      reaches?: NodeSelector[];
      notReachableFrom?: { from: NodeSelector; avoiding?: NodeSelector; ownIcons?: boolean };
    }
  /** from から to への直接の矢印が無い（途中に何か挟むべき）。白紙でも成立するので、allOf で path などと組み合わせる */
  | { type: 'noDirectEdge'; from: NodeSelector; to: NodeSelector }
  /**
   * from から to への直接の矢印のうち、through を迂回するものが無い。次の2つを迂回とみなす。白紙でも成立するので、allOf で path などと組み合わせる
   * - 別のVPCの枠の中へ、直接つないでいる
   * - from から through を通って届く相手に、直接もつないでいる（VPCの枠を描いていない図でも見つけるため）
   * 同じVPCの枠の中どうしの矢印は、迂回とみなさない
   */
  | { type: 'noBypass'; from: NodeSelector; to: NodeSelector; through: NodeSelector }
  /** from から到達できる target が入っているVPCのどれか1つに、with の枠やアイコンもすべて入っている */
  | { type: 'sameVpc'; from: NodeSelector; target: NodeSelector; with: NodeSelector[] }
  /** 1つの target ノードが、links のすべてとつながっている。from からその target へ届くか、target から to へ届けばよい */
  | { type: 'joined'; target: NodeSelector; links: { from?: NodeSelector; to?: NodeSelector }[] }
  /**
   * target が1つ以上あり、そのすべてが in の枠に入っている（いちばん内側の枠で見る）。'outside' は、VPCやサブネットの外。
   * from を書くと、from から到達できるものだけを見る。枠には矢印がつながらないので、枠そのものの置き場所を見るときは書かない
   */
  | { type: 'placed'; target: NodeSelector; in: NodeSelector | 'outside'; from?: NodeSelector }
  /** いずれかのルールを満たす（別解の許容） */
  | { type: 'anyOf'; rules: CheckRule[] }
  /** すべてのルールを満たす（1つの項目で、合わせて見たいとき） */
  | { type: 'allOf'; rules: CheckRule[] };

export interface Check {
  id: string;
  label: string;
  /** 満たせていない場合の一言 */
  hint: string;
  rule: CheckRule;
}

/** 用語の一言説明 */
export interface Term {
  name: string;
  note: string;
}

/**
 * 採点後に、構成の理由を自分の言葉で答える練習の1問。点数には入れない。
 * 図の組み方で答えが変わるので、どの構成を選んだ人でも答えられる聞き方にする
 */
export interface ReasonQuestion {
  /** 書いた答えを端末に残すときの名前にも使う。公開後は変えない */
  id: string;
  question: string;
  /** 回答例（1つの例）。結論から、口で話せる長さで書く */
  answer: string;
  /** どの構成を選んでも触れたいこと。自分の答えと見比べる目安 */
  points: string[];
  /** 質問か回答例に出てくる言葉の説明。質問に出てくるものは、書く前から見せる */
  terms: Term[];
}

/** 前提として決めてあるネットワーク。解く人は変えられず、採点もしない */
export interface GivenNetwork {
  /** 図の下に敷く枠とアイコン。解く人の図（保存・採点するもの）には混ぜない */
  nodes: GivenNode[];
}

export interface GivenNode extends DiagramNode {
  /** サービス名の代わりに出す名前（「東京リージョン」など） */
  label?: string;
}

export interface Problem {
  id: string;
  title: string;
  difficulty: 1 | 2 | 3;
  /** 分野（fields.ts）。一覧を絞るときに使う */
  field: FieldId;
  /** 練習になること。一覧で選ぶ手がかりにするので、短い一言で書く（README の表と同じ文） */
  focus: string;
  scenario: string;
  /** 決まっているネットワーク構成は「前提：」で始まる要件に書く */
  requirements: string[];
  /** ネットワークを考えさせないお題で、VPCやリージョンが関わるときに書く。考えるお題では、代わりにパレットに枠を入れる */
  network?: GivenNetwork;
  /** パレットに出すサービス（問題ごとに厳選） */
  palette: string[];
  checks: Check[];
  modelAnswer: Diagram;
  modelAnswerNote?: string;
  reasons: ReasonQuestion[];
}

export interface CheckResult {
  id: string;
  label: string;
  passed: boolean;
  hint?: string;
}

export interface ScoreResult {
  score: number;
  passed: number;
  total: number;
  results: CheckResult[];
}
