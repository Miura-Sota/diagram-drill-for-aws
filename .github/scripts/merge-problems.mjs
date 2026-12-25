// 週1回のお題作り（.claude/skills/weekly-problems）のPRを、条件がすべてそろったときだけマージする。
// 判断はAIに任せず、ここに書いた条件だけで決める。条件は CLAUDE.md の「マージの方針」と同じか、それより厳しい。
//
// 試すだけ（マージしない）: node .github/scripts/merge-problems.mjs <PRの枝> --dry-run
import { execFileSync } from 'node:child_process';

const REPO = process.env.GITHUB_REPOSITORY ?? 'Miura-Sota/diagram-drill-for-aws';
const [branch, flag] = process.argv.slice(2);
const dryRun = flag === '--dry-run';

const PREFIX = 'claude/problem-loop-';
const PROBLEMS = 'packages/shared/src/problems.ts';
const TESTS = 'packages/shared/src/problems.test.ts';
const ALLOWED = [PROBLEMS, TESTS, 'README.md'];
const WORKFLOWS = ['.github/workflows/ci.yml', '.github/workflows/verify.yml', '.github/workflows/claude-review.yml'];
const REVIEW = '.github/workflows/claude-review.yml';

const api = (path, ...args) => {
  const out = execFileSync('gh', ['api', `repos/${REPO}/${path}`, ...args], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  return out ? JSON.parse(out) : null;
};
/** マージしない理由を出して終わる。まだ途中のことも多いので、失敗にはしない */
const hold = (reason) => {
  console.log(`マージしません: ${reason}`);
  process.exit(0);
};
const removedLines = (file) => (file.patch ?? '').split('\n').filter((l) => l.startsWith('-')).map((l) => l.slice(1));

if (!branch) throw new Error('PRの枝の名前を指定してください');
if (!branch.startsWith(PREFIX) && !dryRun) hold(`${PREFIX} で始まる枝ではありません`);

const owner = REPO.split('/')[0];
const [found] = api(`pulls?state=open&base=main&head=${owner}:${encodeURIComponent(branch)}`);
if (!found) hold('main 向けの開いているPRがありません');
const pr = api(`pulls/${found.number}`);
const sha = pr.head.sha;
if (pr.draft) hold('下書きのPRです');
if (pr.head.repo?.full_name !== pr.base.repo.full_name) hold('ほかのリポジトリからのPRです');

// 1. 触ってよいファイルだけか。公開済みのお題とそのテストを、書き換えたり消したりしていないか
const files = api(`pulls/${pr.number}/files?per_page=100`);
const outside = files.filter((f) => !ALLOWED.includes(f.filename) || f.status !== 'modified');
if (outside.length > 0) hold(`お題作りで触らないファイルがあります（${outside.map((f) => f.filename).join('、')}）`);
const problems = files.find((f) => f.filename === PROBLEMS);
if (!problems?.patch) hold('お題が増えていないか、変更が大きすぎて中身を確かめられません');
if (problems.deletions > 0) hold('公開済みのお題か用語の行が変わっています');
const tests = files.find((f) => f.filename === TESTS);
if (!tests?.patch) hold('テストが増えていないか、変更が大きすぎて中身を確かめられません');
// 「お題は N 問以上」の数字だけは書き換えてよい
const changedTests = removedLines(tests).filter((l) => !/^\s*(it\('問題は\d+問以上', \(\) => \{|expect\(PROBLEMS\.length\)\.toBeGreaterThanOrEqual\(\d+\);)$/.test(l));
if (changedTests.length > 0) hold('今あるテストの行が変わっています');

// 2. いまの中身に対する3つの確認が、すべて成功しているか
const { workflow_runs: runs } = api(`actions/runs?head_sha=${sha}&event=pull_request&per_page=100`);
const latest = (path) => runs.filter((r) => r.path.split('@')[0] === path).sort((a, b) => b.run_number - a.run_number)[0];
for (const path of WORKFLOWS) {
  const run = latest(path);
  if (!run) hold(`${path} がまだ動いていません`);
  if (run.status !== 'completed') hold(`${run.name} が終わっていません`);
  if (run.conclusion !== 'success') hold(`${run.name} が成功していません（${run.conclusion}）`);
}

// 3. いまの中身に対する自動レビューの判定。前のプッシュへのコメントは数えない
const startedAt = Date.parse(latest(REVIEW).run_started_at);
const verdict = api(`issues/${pr.number}/comments?per_page=100&since=${new Date(startedAt).toISOString()}`)
  .filter((c) => c.user.login === 'claude[bot]' && c.user.type === 'Bot' && Date.parse(c.created_at) >= startedAt)
  .at(-1);
if (!verdict) hold('自動レビューの判定コメントがありません');
const says = (line) => verdict.body.split('\n').some((l) => l.replace(/[*\s]/g, '') === line);
if (!says('判定:高・中の指摘なし')) hold('自動レビューの判定が「高・中の指摘なし」ではありません');
if (!says('マージ区分:AIマージ可')) hold('自動レビューのマージ区分が「AIマージ可」ではありません');

if (dryRun) {
  console.log(`PR #${pr.number} は条件を満たしています（試しなので、マージはしていません）`);
  process.exit(0);
}

// 確かめたあとに中身が変わっていたら、sha が合わずに失敗する
api(`pulls/${pr.number}/merge`, '-X', 'PUT', '-f', 'merge_method=merge', '-f', `sha=${sha}`);
console.log(`PR #${pr.number} をマージしました`);
// GitHub Actions がマージしても、main のテストと公開は自動では始まらないので、ここで始める
api('actions/workflows/ci.yml/dispatches', '-X', 'POST', '-f', 'ref=main');
console.log('main のテストと公開を始めました');
