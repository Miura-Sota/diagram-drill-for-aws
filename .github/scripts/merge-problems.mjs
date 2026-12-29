// 週1回のお題作り（.claude/skills/weekly-problems）のPRを、条件がすべてそろったときだけマージする。
// 判断はAIに任せず、ここに書いた条件だけで決める。条件は CLAUDE.md の「マージの方針」と同じか、それより厳しい。
//
// 試すだけ（マージしない。マージ済みのPRでも試せる）: node .github/scripts/merge-problems.mjs <PRの枝> --dry-run
import { execFileSync } from 'node:child_process';

const REPO = process.env.GITHUB_REPOSITORY ?? 'Miura-Sota/diagram-drill-for-aws';
const [branch, flag] = process.argv.slice(2);
const dryRun = flag === '--dry-run';

const PREFIX = 'claude/problem-loop-';
const PROBLEMS = 'packages/shared/src/problems.ts';
const TESTS = 'packages/shared/src/problems.test.ts';
/** 文書で変えてよい行。お題の表の行の追加と問題数、「分かっている抜け」だけ */
const DOCS = {
  'README.md': (l) => /^\+\| [123] \| [^|]+ \| [^|]+ \|$/.test(l) || /^[+-]いまは\d+問。/.test(l),
  'docs/GUIDE.md': (l) => /^[+-]- 分かっている抜け: /.test(l),
};
const ALLOWED = [PROBLEMS, TESTS, ...Object.keys(DOCS)];
const WORKFLOWS = ['.github/workflows/ci.yml', '.github/workflows/verify.yml'];
/** 自動レビュー（Codex）のアカウント。設定は GitHub の Codex アプリ側、観点は AGENTS.md */
const REVIEWER = 'chatgpt-codex-connector[bot]';
const REVIEW_WAIT_MINUTES = 20;

const api = (path, ...args) => {
  const out = execFileSync('gh', ['api', `repos/${REPO}/${path}`, ...args], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  return out ? JSON.parse(out) : null;
};
/** マージしない理由を出して終わる。まだ途中のことも多いので、失敗にはしない */
const hold = (reason) => {
  console.log(`マージしません: ${reason}`);
  process.exit(0);
};

if (!branch) throw new Error('PRの枝の名前を指定してください');
if (!branch.startsWith(PREFIX) && !dryRun) hold(`${PREFIX} で始まる枝ではありません`);

const owner = REPO.split('/')[0];
const [found] = api(`pulls?state=${dryRun ? 'all' : 'open'}&base=main&head=${owner}:${encodeURIComponent(branch)}`);
if (!found) hold('main 向けのPRがありません');
const pr = api(`pulls/${found.number}`);
const sha = pr.head.sha;
if (pr.draft) hold('下書きのPRです');
if (pr.head.repo?.full_name !== pr.base.repo.full_name) hold('ほかのリポジトリからのPRです');

// 1. 触ってよいファイルだけか
const files = api(`pulls/${pr.number}/files?per_page=100`);
const outside = files.filter((f) => !ALLOWED.includes(f.filename) || f.status !== 'modified');
if (outside.length > 0) hold(`お題作りで触らないファイルがあります（${outside.map((f) => f.filename).join('、')}）`);

// 文書は、決めた行だけが変わっているか。リンクは足せない
for (const [name, allowed] of Object.entries(DOCS)) {
  const doc = files.find((f) => f.filename === name);
  if (!doc) continue;
  const changed = (doc.patch ?? '').split('\n').filter((l) => /^[+-]/.test(l));
  if (changed.length === 0 || !changed.every((l) => allowed(l) && !(l.startsWith('+') && /https?:|\]\(/.test(l)))) hold(`${name} で、お題作りで変えてよい行のほかが変わっています`);
}

// 2. 決まった場所に足しただけか。中身を動かさず、文字だけで比べる（マージの権限があるので、PRのコードは実行しない）
const base = pr.merged ? pr.base.sha : api(`compare/main...${sha}`).merge_base_commit.sha;
const read = (path, ref) => execFileSync('gh', ['api', `repos/${REPO}/contents/${path}?ref=${ref}`, '-H', 'Accept: application/vnd.github.raw+json'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
/** marks の直前に足した分だけを返す。ほかの場所が1文字でも変わっていたら null */
function insertions(before, after, marks) {
  const added = [];
  let rest = after;
  let from = 0;
  for (const mark of marks) {
    const at = before.indexOf(mark, from);
    if (at < 0 || before.indexOf(mark, at + 1) >= 0) throw new Error(`足す場所の目印が1つに決まりません: ${mark.trim()}`);
    const kept = before.slice(from, at);
    if (!rest.startsWith(kept)) return null;
    rest = rest.slice(kept.length);
    const end = rest.indexOf(mark);
    if (end < 0) return null;
    added.push(rest.slice(0, end));
    rest = rest.slice(end);
    from = at;
  }
  return rest === before.slice(from) ? added : null;
}
/** お題の並びから、1問ずつのid（いちばん外側のかっこのすぐ内側にあるもの）を取り出す。行の形には頼らない。読めない形なら null */
function idsOf(text) {
  const tokens = text.match(/'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*|\w+|\S/g)?.filter((t) => !t.startsWith('//')) ?? [];
  const ids = [];
  let depth = 0;
  let count = 0;
  for (const [i, token] of tokens.entries()) {
    if (depth === 0 && token !== '{' && token !== ',') return null;
    if (depth === 0 && token === '{') count++;
    if (depth === 1 && token === 'id' && tokens[i + 1] === ':') {
      const value = tokens[i + 2] ?? '';
      if (!value.startsWith("'")) return null;
      ids.push(value.slice(1, -1));
    }
    if ('{[('.includes(token)) depth++;
    if ('}])'.includes(token)) depth--;
  }
  return depth === 0 && ids.length === count ? ids : null;
}
/** ファイル全体から、公開済みのお題のidを取り出す */
const publishedIds = (file) => {
  const start = 'export const PROBLEMS: Problem[] = [\n';
  const from = file.indexOf(start);
  const ids = from < 0 ? null : idsOf(file.slice(from + start.length, file.indexOf('];\n\n/** Map なので', from)));
  if (!ids?.length) throw new Error('公開済みのお題を読み取れません');
  return ids;
};
/**
 * データ（文字列・数・決まった名前の項目）だけでできているか。文字列とコメントを除いた残りに、
 * 決まった名前と括弧・コンマ・コロン・数字しかなければ、式や関数は書けない
 */
function onlyData(text, names) {
  const rest = text.replace(/'(?:[^'\\\n]|\\['\\n])*'|\/\/[^\n]*/g, ' ');
  return /^[\s{}[\](),:\w-]*$/.test(rest) && (rest.match(/[A-Za-z_]\w*/g) ?? []).every((name) => names.has(name));
}
const PROBLEM_WORDS = new Set(
  ('id title difficulty focus scenario requirements palette checks label hint rule rules type target min option from all to via through reaches ' +
    'notReachableFrom avoiding role service anyOf modelAnswer modelAnswerNote reasons question answer points terms diagram PUBLISHER network nodes WEB_VPC placed in true false').split(' '),
);
const TEST_WORDS = new Set(['name', 'diagram', 'graphOf', 'fails']);

const oldProblems = read(PROBLEMS, base);
const problems = insertions(oldProblems, read(PROBLEMS, sha), ['} as const satisfies Record<string, string>;\n', '];\n\n/** Map なので']);
if (!problems) hold('公開済みのお題や用語など、足してよい場所のほかが変わっています');
const [newTerms, newProblems] = problems;
if (!/^(?:  (?:'[^'\\\n]+'|[^\s'":[\]()]+): '[^'\\\n]*',\n)*$/.test(newTerms)) hold('用語の書き方が決まりと違います');
if (!onlyData(newProblems, PROBLEM_WORDS)) hold('足したお題に、データ以外のコードが入っています');
const added = idsOf(newProblems);
if (!added) hold('足したお題の形が決まりと違います');
if (added.length < 1 || added.length > 2) hold('足すお題は1〜2問だけです');
const known = publishedIds(oldProblems);
const inMain = publishedIds(read(PROBLEMS, 'main'));
if (new Set(added).size !== added.length || added.some((id) => known.includes(id) || (!pr.merged && inMain.includes(id)))) hold('お題のidが重なっています');

// 「お題は N 問以上」の数字だけは変わってよいので、問題数と合うことを確かめ、そろえてから比べる
const COUNT = /it\('問題は(\d+)問以上', \(\) => \{\n    expect\(PROBLEMS\.length\)\.toBeGreaterThanOrEqual\((\d+)\);/;
const oldTests = read(TESTS, base);
const newTests = read(TESTS, sha);
const [, inName, inCheck] = newTests.match(COUNT) ?? [];
const total = known.length + added.length;
if (!COUNT.test(oldTests) || Number(inName) !== total || Number(inCheck) !== total) hold(`テストの「N問以上」を${total}にしてください`);
const tests = insertions(oldTests.replace(COUNT, 'N'), newTests.replace(COUNT, 'N'), ['};\n\n/** 模範解答の補足', '};\n\nconst cases =']);
if (!tests) hold('今あるテストが変わっています');
for (const text of tests) {
  if (!onlyData(text, TEST_WORDS)) hold('足したテストに、図のデータ以外のコードが入っています');
  const names = [...text.matchAll(/^  '([^']+)': \[$/gm)].map((m) => m[1]);
  if (names.join() !== added.join()) hold('足したお題の、崩した図か別解のテストがありません（お題と同じ順に書きます）');
}

// 3. いまの中身に対するテストと画面の確認が、すべて成功しているか
const { workflow_runs: runs } = api(`actions/runs?head_sha=${sha}&event=pull_request&per_page=100`);
const latest = (path) => runs.filter((r) => r.path.split('@')[0] === path).sort((a, b) => b.run_number - a.run_number)[0];
for (const path of WORKFLOWS) {
  const run = latest(path);
  if (!run) hold(`${path} がまだ動いていません`);
  if (run.status !== 'completed') hold(`${run.name} が終わっていません`);
  if (run.conclusion !== 'success') hold(`${run.name} が成功していません（${run.conclusion}）`);
}

// 4. いまの中身に対する Codex のレビュー。終わるまで待つ。前のプッシュへのレビューは数えない。
// 終わり方は3つ: 指摘つきのレビュー、「大きな問題なし」のコメント、PRへの👍だけ
const pushedAt = Math.min(...runs.map((r) => Date.parse(r.created_at)));
const byReviewer = (x) => x.user?.login === REVIEWER && x.user.type === 'Bot';
/** ページをまたいで全部読む。途中までで「指摘なし」としないため */
const all = (path) => {
  const items = [];
  for (let page = 1; ; page++) {
    const part = api(`${path}?per_page=100&page=${page}`);
    items.push(...part);
    if (part.length < 100) return items;
  }
};
/** 指摘の重要度（P0〜P3）。読めないものは null */
const priorityOf = (body) => body.match(/\bP([0-3])\b/)?.[1] ?? null;
function readReview() {
  const reviews = all(`pulls/${pr.number}/reviews`).filter((r) => byReviewer(r) && r.commit_id === sha);
  if (reviews.length > 0) {
    const ids = new Set(reviews.map((r) => r.id));
    const findings = all(`pulls/${pr.number}/comments`).filter((c) => byReviewer(c) && ids.has(c.pull_request_review_id));
    // 本文にだけ指摘があるときや、重要度が読めないときも、安全な側に倒して止める
    if (findings.length === 0) return 'レビューの指摘を読み取れません';
    const serious = findings.filter((c) => !['2', '3'].includes(priorityOf(c.body)));
    return serious.length > 0 ? `P0・P1（または重要度が読めない）指摘が${serious.length}件あります` : 'ok';
  }
  const clean = all(`issues/${pr.number}/comments`).some((c) => {
    const commit = c.body.match(/Reviewed commit:\W*([0-9a-f]{7,40})/)?.[1];
    return byReviewer(c) && commit && sha.startsWith(commit) && /Didn't find any major issues/.test(c.body);
  });
  if (clean) return 'ok';
  // 👍にはコミットの番号がないので、いまの中身がプッシュされたあとに付いたものだけを数える。👀（レビュー中）があれば待つ
  const reactions = all(`issues/${pr.number}/reactions`).filter(byReviewer);
  if (reactions.some((r) => r.content === 'eyes')) return null;
  return reactions.some((r) => r.content === '+1' && Date.parse(r.created_at) > pushedAt) ? 'ok' : null;
}
const giveUpAt = Date.now() + (dryRun ? 0 : REVIEW_WAIT_MINUTES * 60_000);
let review = readReview();
while (review === null && Date.now() < giveUpAt) {
  await new Promise((done) => setTimeout(done, 30_000));
  review = readReview();
}
if (review === null) hold('いまの中身に対する Codex のレビューが、まだありません（PRに「@codex review」とコメントすると頼めます）');
if (review !== 'ok') hold(`Codex のレビュー: ${review}`);

if (dryRun) {
  console.log(`PR #${pr.number} は条件を満たしています（試しなので、マージはしていません）`);
  process.exit(0);
}

// 確かめたあとに中身が変わっていたら、sha が合わずに失敗する
api(`pulls/${pr.number}/merge`, '-X', 'PUT', '-f', 'merge_method=merge', '-f', `sha=${sha}`);
console.log(`PR #${pr.number} をマージしました`);
// GitHub Actions がマージしても、main のテストと公開は自動では始まらないので、ここで始める
try {
  api('actions/workflows/ci.yml/dispatches', '-X', 'POST', '-f', 'ref=main');
} catch {
  throw new Error('マージはできましたが、main のテストと公開を始められませんでした。Actions の画面で CI の「Run workflow」を main に対して押してください');
}
console.log('main のテストと公開を始めました');
