/** 役割（ロール）。採点はサービス名ではなく役割で行う */
export type Role =
  | 'client' | 'dns' | 'cdn' | 'cache' | 'waf' | 'load-balancer' | 'api'
  | 'compute' | 'container' | 'serverless' | 'database' | 'rdb' | 'nosql'
  | 'in-memory-cache' | 'object-storage' | 'static-hosting' | 'auth' | 'queue' | 'pubsub'
  | 'monitoring' | 'stream' | 'stream-delivery' | 'event-bus' | 'device';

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
   */
  | { type: 'option'; target: NodeSelector; option: string; from: NodeSelector; all?: boolean }
  /** from から to へ矢印をたどって到達できる（via を順に経由）。始点や経由に使ったノードは終点にできない */
  | { type: 'path'; from: NodeSelector; to: NodeSelector; via?: NodeSelector[] }
  /** from から to へのすべての経路が through を通る（迂回路が無い）。経路が無い場合も成立 */
  | { type: 'mustPass'; from: NodeSelector; to: NodeSelector; through: NodeSelector }
  /** from から到達できる target ノードが min 個以上ある */
  | { type: 'reachableCount'; from: NodeSelector; target: NodeSelector; min: number }
  /** from から to への直接の矢印が無い（途中に何か挟むべき） */
  | { type: 'noDirectEdge'; from: NodeSelector; to: NodeSelector }
  /** いずれかのルールを満たす（別解の許容） */
  | { type: 'anyOf'; rules: CheckRule[] };

export interface Check {
  id: string;
  label: string;
  /** 満たせていない場合の一言 */
  hint: string;
  rule: CheckRule;
}

export interface Problem {
  id: string;
  title: string;
  difficulty: 1 | 2 | 3;
  scenario: string;
  requirements: string[];
  /** パレットに出すサービス（問題ごとに厳選） */
  palette: string[];
  checks: Check[];
  modelAnswer: Diagram;
  modelAnswerNote?: string;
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
