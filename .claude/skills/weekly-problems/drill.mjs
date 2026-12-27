// お題作りで使う道具。使い方は同じフォルダの SKILL.md。
// 動かし方: npx tsx .claude/skills/weekly-problems/drill.mjs <show|score> <お題のid> [図のファイル]
import { readFile } from 'node:fs/promises';
import { findProblem, findService, graphOf, scoreProblem } from '../../../packages/shared/src/index.ts';

const [command, id, file] = process.argv.slice(2);
const stop = (message) => {
  console.error(message);
  process.exit(2);
};

const problem = findProblem(id);
if (!problem) stop(`お題がありません: ${id}`);

/** 解く人に見せてよいものだけを出す（採点項目・ヒント・模範解答は出さない） */
function show() {
  const palette = problem.palette.map((serviceId) => {
    const s = findService(serviceId);
    const options = s.options.map((o) => `${o.id}（${o.label}）`).join('、');
    return `- ${s.id}: ${s.name}${options ? ` ／ 設定: ${options}` : ''}`;
  });
  return [
    `# ${problem.title}（難易度${problem.difficulty}）`,
    problem.scenario,
    '## 要件',
    ...problem.requirements.map((r) => `- ${r}`),
    ...(problem.network ? ['## 前提のネットワーク（決まっているもの。図には描かなくてよい）', problem.network.text] : []),
    '## 使えるサービス',
    ...palette,
    ...(problem.palette.some((id) => findService(id).frame)
      ? ['## 枠の書き方', 'VPCやサブネットは枠で、矢印はつなげない。枠を先に書き、中に入れるものは4つ目に枠のidを書く（例: ["pub","public-subnet",[],"vpc"], ["alb","alb",[],"pub"]）']
      : []),
  ].join('\n');
}

/** 書き間違いのまま採点して「採点がおかしい」と誤解しないよう、先に形を確かめる */
function mistakes(answer) {
  const { nodes, edges } = answer ?? {};
  const isNode = (n) => Array.isArray(n) && typeof n[0] === 'string' && typeof n[1] === 'string' && (n[2] === undefined || Array.isArray(n[2])) && (n[3] === undefined || typeof n[3] === 'string');
  const isEdge = (e) => Array.isArray(e) && e.length === 2;
  if (!Array.isArray(nodes) || !nodes.every(isNode)) return ['nodes は [["id", "サービス", ["設定"]], …] の形で書いてください（枠の中に入れるものは、4つ目に枠のid）'];
  if (!Array.isArray(edges) || !edges.every(isEdge)) return ['edges は [["始点のid", "終点のid"], …] の形で書いてください'];
  const ids = new Set(nodes.map(([nodeId]) => nodeId));
  const isFrame = (nodeId) => findService(nodes.find(([other]) => other === nodeId)?.[1])?.frame === true;
  const misplaced = nodes.filter(([, , , at], i) => at !== undefined && !(isFrame(at) && nodes.findIndex(([other]) => other === at) < i));
  return [
    ...(ids.size === nodes.length ? [] : ['アイコンのidが重なっています']),
    ...misplaced.map(([nodeId, , , at]) => `${nodeId}: 入れる枠 ${at} が、先に書かれていません`),
    ...edges.flat().filter(isFrame).map((nodeId) => `${nodeId} は枠なので、矢印はつなげません`),
    ...nodes.flatMap(([nodeId, serviceId, options = []]) => {
      if (!problem.palette.includes(serviceId)) return [`${nodeId}: ${serviceId} はこのお題では使えません`];
      const known = findService(serviceId).options.map((o) => o.id);
      return options.filter((o) => !known.includes(o)).map((o) => `${nodeId}: ${serviceId} に ${o} という設定はありません`);
    }),
    ...edges.flat().filter((nodeId) => !ids.has(nodeId)).map((nodeId) => `矢印の先の ${nodeId} がありません`),
    ...edges.filter(([a, b]) => a === b).map(([a]) => `${a} から自分自身への矢印があります（画面では描けません）`),
  ];
}

async function score() {
  if (!file) stop('図のファイルを指定してください');
  const answers = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(answers) || answers.length === 0) stop('図は [{ name, nodes, edges }] の形で書いてください');
  let ok = true;
  for (const answer of answers) {
    const wrong = mistakes(answer);
    if (wrong.length > 0) {
      ok = false;
      console.log(`書き間違い  ${answer?.name ?? '名前なし'}\n${wrong.map((w) => `  - ${w}`).join('\n')}`);
      continue;
    }
    const result = scoreProblem(graphOf(answer.nodes, answer.edges), problem);
    if (result.passed < result.total) ok = false;
    console.log(`${result.score}点（${result.passed}/${result.total}）  ${answer.name}`);
    for (const r of result.results.filter((x) => !x.passed)) console.log(`  - ${r.id}: ${r.label} → ${r.hint}`);
  }
  // すべて満点なら 0、1つでも欠けたら 1
  process.exitCode = ok ? 0 : 1;
}

if (command === 'show') console.log(show());
else if (command === 'score') await score();
else stop('使い方: drill.mjs show <お題のid> ／ drill.mjs score <お題のid> <図のファイル.json>');
