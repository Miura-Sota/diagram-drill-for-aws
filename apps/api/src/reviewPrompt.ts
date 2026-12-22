import { findService, scoreProblem, type Diagram, type Problem, type Review } from '@dojo/shared';

export interface ReviewPrompt {
  system: string;
  user: string;
}

const SYSTEM = `あなたはAWSの設計を教える先輩エンジニアです。学習者が練習アプリで描いたAWS構成図を読み、日本語で講評します。

- 要件を満たすか、可用性・性能・セキュリティ・運用・コストの面でどうかを、図に描かれている内容だけを根拠に述べる
- 合否は別の自動採点で決まっている。採点結果と食い違うことは書かず、チェック項目の言い換えではなく「なぜそうするのか」を補う
- 「未達成」の項目には漏れなく触れる。同じ直し方で済む項目は1つにまとめてよい
- 採点に出ない点も見る。矢印を1本ずつたどり、各サービスが何のために使われているかを確かめる。役割の近いサービスを併用していて、分ける理由が図や要件から読み取れなければ、まとめる案を示す
- 正解はひとつではない。要件を満たす別の組み方は認め、好みの違いを欠点として書かない
- アプリで選べるのは「使えるサービス」とそのオプションだけ。描けないもの（VPC、サブネット、IAMなど）が無いことを欠点にしない
- 矢印はリクエストの向きを表す
- 同じサービスが複数あるときの「#1」「#2」は区別のための番号で、学習者の画面には出ない。講評には番号や記号を書かず、「キューから呼ばれるLambda」のようにつながりで呼ぶ
- 確信が持てない料金や上限値などの数字は書かない
- 丁寧で前向きな口調にし、専門用語には短い説明を添える

次の形のJSONだけを返す。
- summary: 全体の講評。2文、120字以内
- good: 良い点。1〜3個、各1文、60字以内
- improve: 直すとよい点。優先度の高い順に並べる。未達成の項目をすべて含め、採点に出ない点は大事なものを2個まで加える。どちらも無ければ空にする。point は何をどう変えるか、reason はその理由。どちらも1文、80字以内`;

/**
 * 図を文章にする。ノードのIDは利用者が自由に決められる文字列なので載せず、サービス名（同じものが複数あれば番号つき）で書く。
 * これで利用者の書いた文字がAIに渡らず、図に指示文を仕込まれることがない。講評に内部の記号が出るのも防ぐ
 */
export function describeDiagram(diagram: Diagram): string {
  const count = new Map<string, number>();
  for (const n of diagram.nodes) count.set(n.serviceId, (count.get(n.serviceId) ?? 0) + 1);
  const seen = new Map<string, number>();
  const label = new Map(
    diagram.nodes.map((n) => {
      const no = (seen.get(n.serviceId) ?? 0) + 1;
      seen.set(n.serviceId, no);
      return [n.id, `${findService(n.serviceId)?.name ?? '不明'}${count.get(n.serviceId)! > 1 ? ` #${no}` : ''}`];
    }),
  );
  const nodes = diagram.nodes.map((n) => {
    const service = findService(n.serviceId);
    const options = (service?.options ?? []).map((o) => `${o.label}=${n.options[o.id] === true ? '有効' : '無効'}`);
    return `- ${label.get(n.id)}${options.length ? `（${options.join('、')}）` : ''}`;
  });
  const edges = diagram.edges.map((e) => `- ${label.get(e.from)} → ${label.get(e.to)}`);
  return `サービス:\n${nodes.join('\n') || '- なし'}\n矢印:\n${edges.join('\n') || '- なし'}`;
}

/**
 * 講評に残った区別用の番号（「Lambda #1」など）を消す。画面に出ない番号なので、学習者には意味が分からない。
 * 指示文でも書かないよう頼んでいるが、守られないことがあるため、表示前に必ず通す
 */
export function removeNodeNumbers(review: Review): Review {
  const clean = (s: string) => s.replace(/[ 　]*[#＃][ 　]*[0-9０-９]+/g, '');
  return {
    summary: clean(review.summary),
    good: review.good.map(clean),
    improve: review.improve.map((i) => ({ point: clean(i.point), reason: clean(i.reason) })),
  };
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
