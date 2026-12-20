/** 役割（ロール）。採点はサービス名ではなく役割で行う */
export type Role =
  | 'client' | 'dns' | 'cdn' | 'cache' | 'waf' | 'load-balancer' | 'api'
  | 'compute' | 'container' | 'serverless' | 'database' | 'rdb' | 'nosql'
  | 'object-storage' | 'static-hosting' | 'auth' | 'queue' | 'pubsub'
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

/** ノード指定子: 役割 or サービスID */
export type NodeSelector = { role: Role } | { service: string };

export type CheckRule =
  /** 指定役割のノードが min 個以上ある */
  | { type: 'exists'; target: NodeSelector; min?: number }
  /** 指定役割のノードのうち、いずれかで option が有効 */
  | { type: 'option'; target: NodeSelector; option: string }
  /** from から to へ矢印をたどって到達できる（via を順に経由） */
  | { type: 'path'; from: NodeSelector; to: NodeSelector; via?: NodeSelector[] }
  /** from から to への直接の矢印が無い（途中に何か挟むべき） */
  | { type: 'noDirectEdge'; from: NodeSelector; to: NodeSelector };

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
