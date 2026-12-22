import { findService, scoreProblem, type Diagram, type Problem } from '@dojo/shared';

export interface ReviewPrompt {
  system: string;
  user: string;
}

const SYSTEM = `あなたはAWSの設計を教える先輩エンジニアです。学習者が練習アプリで描いたAWS構成図を読み、日本語で講評します。

- 要件を満たすか、可用性・性能・セキュリティ・運用・コストの面でどうかを、図に描かれている内容だけを根拠に述べる
- 合否は別の自動採点で決まっている。採点結果と食い違うことは書かず、チェック項目の言い換えではなく「なぜそうするのか」を補う
- 正解はひとつではない。要件を満たす別の組み方は認め、好みの違いを欠点として書かない
- アプリで選べるのは「使えるサービス」とそのオプションだけ。描けないもの（VPC、サブネット、IAMなど）が無いことを欠点にしない
- 矢印はリクエストの向きを表す
- 確信が持てない料金や上限値などの数字は書かない
- 丁寧で前向きな口調にし、専門用語には短い説明を添える

次の形のJSONだけを返す。
- summary: 全体の講評。2〜3文
- good: 良い点。1〜3個、各1文
- improve: 直すとよい点。優先度の高い順に0〜3個。point は何をどう変えるか、reason はその理由。各1〜2文`;

/** 提供元が構造化出力に対応しているときに渡す JSON Schema（parseReview が受け付ける形） */
export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    good: { type: 'array', items: { type: 'string' } },
    improve: {
      type: 'array',
      items: {
        type: 'object',
        properties: { point: { type: 'string' }, reason: { type: 'string' } },
        required: ['point', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'good', 'improve'],
  additionalProperties: false,
} as const;

/**
 * 図を文章にする。ノードのIDは利用者が自由に決められる文字列なので、そのまま載せずに番号を振り直す。
 * これで利用者の書いた文字がAIに渡らず、図に指示文を仕込まれることがない
 */
export function describeDiagram(diagram: Diagram): string {
  const alias = new Map(diagram.nodes.map((n, i) => [n.id, `n${i + 1}`]));
  const nodes = diagram.nodes.map((n) => {
    const service = findService(n.serviceId);
    const options = (service?.options ?? []).map((o) => `${o.label}=${n.options[o.id] === true ? '有効' : '無効'}`);
    return `- ${alias.get(n.id)}: ${service?.name ?? '不明'}${options.length ? `（${options.join('、')}）` : ''}`;
  });
  const edges = diagram.edges.map((e) => `- ${alias.get(e.from)} → ${alias.get(e.to)}`);
  return `サービス:\n${nodes.join('\n') || '- なし'}\n矢印:\n${edges.join('\n') || '- なし'}`;
}

export function buildReviewPrompt(problem: Problem, diagram: Diagram): ReviewPrompt {
  const { results } = scoreProblem(diagram, problem);
  const palette = problem.palette.map((id) => findService(id)?.name ?? id).join('、');
  return {
    system: SYSTEM,
    user: `# お題: ${problem.title}
${problem.scenario}

要件:
${problem.requirements.map((r) => `- ${r}`).join('\n')}

使えるサービス: ${palette}

# 学習者の構成図
${describeDiagram(diagram)}

# 自動採点の結果
${results.map((r) => `- ${r.passed ? '達成' : '未達成'}: ${r.label}`).join('\n')}`,
  };
}
