// 画面を実際に操作して確かめる。使い方は同じフォルダの SKILL.md。
// Chrome を DevTools の通信（CDP）で直接動かすので、依存ライブラリは足していない（--browser webkit のときだけ Playwright を使う。webkit.mjs）。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttp } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants } from 'node:zlib';
import { accountFlow, fakeBackend, toFakeCognito } from './account.mjs';
import { checkLayouts, markDiffs, takePictures } from './layout.mjs';
import { noDragFlow } from './no-drag.mjs';
import { launchWebKit } from './webkit.mjs';

const { values: args } = parseArgs({
  options: {
    browser: { type: 'string', default: 'chrome' },
    view: { type: 'string', default: 'all' },
    problem: { type: 'string', default: 'static-site' },
    speed: { type: 'boolean', default: false },
    strict: { type: 'boolean', default: false },
    layout: { type: 'boolean', default: false },
    live: { type: 'string' },
    shots: { type: 'boolean', default: false },
    pictures: { type: 'string' },
    against: { type: 'string' },
    root: { type: 'string', default: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..') },
    out: { type: 'string', default: path.join(tmpdir(), 'diagram-drill-verify') },
  },
});

/** 組み立てるコードの場所。前と後を比べるときは、変更前のコードを別の場所に置いて渡す */
const REPO = path.resolve(args.root);
const WEB = path.join(REPO, 'apps/web');

// 速さを測るときの条件は、PageSpeed Insights（Lighthouse）のスマホ・PCの標準にそろえる
const VIEWS = {
  pc: { name: 'PC', width: 1280, height: 800, touch: false, scale: 1, cpu: 1, mbps: 10, rtt: 40 },
  phone: { name: 'スマホ', width: 390, height: 844, touch: true, scale: 2, cpu: 4, mbps: 1.6, rtt: 150 },
};

// 速さの目標（ミリ秒）。2026-12-24 に三浦さんが決めた。5回の中央値を、スマホとPCの両方で比べる
const GOALS = { first: 2000, open: 300, result: 200 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Fail extends Error {}

// ---- アプリを組み立てて配る ----

/** いまの作業中のコードを本番と同じ形に組み立てる。お題と採点は答え合わせに、API（withApi のとき）はログインした人の確認に使うので、直接読み込む */
async function prepare(outDir, withApi) {
  const viteEntry = createRequire(path.join(WEB, 'package.json')).resolve('vite');
  const { build, createServer } = await import(pathToFileURL(path.join(path.dirname(viteEntry), 'index.js')).href)
    .catch(() => import(pathToFileURL(viteEntry).href));
  const load = async () => {
    const vite = await createServer({ root: WEB, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true }, appType: 'custom' });
    try {
      const shared = await vite.ssrLoadModule(path.join(REPO, 'packages/shared/src/index.ts'));
      return { shared, api: withApi && (await vite.ssrLoadModule(path.join(REPO, 'apps/api/src/submissions.ts'))) };
    } finally {
      await vite.close();
    }
  };
  const [loaded] = await Promise.all([load(), build({ root: WEB, logLevel: 'error', build: { outDir, emptyOutDir: true } })]);
  return loaded;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const PACKED = new Set(['.html', '.js', '.css', '.svg', '.json']);

/** 公開サイトと同じように、画面のURLをファイルの名前に直す（本物の CloudFront Functions のコードを動かす） */
const pageUrl = new Function(`${await readFile(new URL('../../../infra/lib/page-url.js', import.meta.url), 'utf8')}; return handler`)();

/** 偽の Cognito での、アプリの番号 */
const CLIENT_ID = 'verify000';

/** 公開サイトと同じく圧縮して配る。backend（まねた API と Cognito）が無ければ、だれもログインできない */
async function serve(dir, backend) {
  const cache = new Map();
  let counted = 0;
  const server = createHttp(async (req, res) => {
    // 自動テストの分は、お題ごとの人数に入れない（apps/web/src/counts.ts）
    if (req.url === '/api/counts') counted++;
    if (backend && /^\/(api\/|cognito$)/.test(req.url)) return backend(req, res);
    try {
      const name = decodeURIComponent(pageUrl({ request: { uri: new URL(req.url, 'http://x').pathname } }).uri);
      const file = path.join(dir, name);
      const ext = path.extname(file);
      if (!file.startsWith(dir + path.sep)) throw new Error('outside');
      if (!cache.has(file)) {
        const body = name === '/config.json'
          ? Buffer.from(JSON.stringify({ apiUrl: `http://localhost:${server.address().port}/api`, userPoolId: 'ap-northeast-1_verify000', userPoolClientId: CLIENT_ID, aiReview: false, signUp: true }))
          : await readFile(file);
        cache.set(file, PACKED.has(ext) ? brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }) : body);
      }
      res.writeHead(200, { 'content-type': TYPES[ext] ?? 'application/octet-stream', ...(PACKED.has(ext) ? { 'content-encoding': 'br' } : {}) });
      res.end(cache.get(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://localhost:${server.address().port}/`, counted: () => counted, close: () => server.close() };
}

// ---- ブラウザ ----

function findChrome() {
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  const found = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ...(process.env.PATH ?? '').split(path.delimiter).flatMap((d) => names.map((n) => path.join(d, n))),
  ].find((p) => p && existsSync(p));
  if (!found) throw new Error('Chrome が見つかりません。CHROME_PATH で場所を渡すか、PR の自動実行「画面の確認」の結果を見てください（SKILL.md）');
  return found;
}

/** ふだんの Chrome とは別の、空のプロファイルで開く。外のサイトにはつながらないようにする */
async function launch(profile, allow) {
  const chrome = spawn(findChrome(), [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--hide-scrollbars', '--lang=ja',
    `--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost${allow ? ` , EXCLUDE ${allow}` : ''}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ws = await new Promise((resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error(`Chrome が起動しません\n${log.slice(-1000)}`)), 20000);
    chrome.stderr.on('data', (d) => {
      log += d;
      const m = /DevTools listening on (ws:\S+)/.exec(log);
      if (m) (clearTimeout(timer), resolve(m[1]));
    });
    chrome.on('error', reject);
    chrome.on('exit', () => reject(new Error(`Chrome が終了しました\n${log.slice(-1000)}`)));
  });
  const socket = new WebSocket(ws);
  await new Promise((r, j) => ((socket.onopen = r), (socket.onerror = () => j(new Error('Chrome に接続できません')))));
  const waiting = new Map();
  const listeners = new Set();
  let seq = 0;
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) return listeners.forEach((f) => f(m));
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(`${w.method}: ${m.error.message}`));
    else w.resolve(m.result);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, { resolve, reject, method });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const chromium = { send, listen: (f) => listeners.add(f) };
  return {
    openPage: (view) => chromePage(chromium, view),
    close: async () => {
      const gone = new Promise((r) => chrome.once('exit', r));
      await Promise.race([send('Browser.close').catch(() => {}), sleep(2000)]);
      await Promise.race([gone, sleep(3000)]);
      chrome.kill('SIGKILL');
    },
  };
}

/** ページを1つ開き、ブラウザごとに違う操作だけを返す（WebKit の分は webkit.mjs）。send は Chrome だけにある */
/** 使うキーの番号と、入る文字 */
const KEYS = { Tab: [9], Enter: [13, '\r'], ' ': [32, ' '], Delete: [46], ArrowLeft: [37], ArrowUp: [38], ArrowRight: [39], ArrowDown: [40] };

async function chromePage(browser, view) {
  const { browserContextId } = await browser.send('Target.createBrowserContext');
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => browser.send(method, params, sessionId);
  const errors = [];
  browser.listen((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => String(a.value ?? a.description).split('\n')[0]).filter((t) => t && !t.startsWith('%')).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    if (m.method === 'Page.javascriptDialogOpening') {
      errors.push(`思わぬ確認が出た: ${m.params.message}`);
      void send('Page.handleJavaScriptDialog', { accept: false });
    }
  });
  await Promise.all(['Page', 'Runtime', 'Log', 'Network'].map((d) => send(`${d}.enable`)));
  await send('Emulation.setDeviceMetricsOverride', { width: view.width, height: view.height, deviceScaleFactor: view.scale, mobile: view.touch });
  if (view.touch) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  /** ページの中で関数を動かす */
  const run = async (fn, ...params) => {
    const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(params)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const point = (type, { x, y }) =>
    view.touch
      ? send('Input.dispatchTouchEvent', { type: { down: 'touchStart', move: 'touchMove', up: 'touchEnd' }[type], touchPoints: type === 'up' ? [] : [{ x, y }] })
      : send('Input.dispatchMouseEvent', { type: { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' }[type], x, y, button: 'left', buttons: type === 'up' ? 0 : 1, clickCount: 1 });
  return {
    errors,
    send,
    run,
    press: async (at) => {
      await point('down', at);
      await point('up', at);
    },
    drag: async (from, to) => {
      await point('down', from);
      for (let i = 1; i <= 6; i++) await point('move', { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 });
      // 人と同じく、止めてから離す。動かしたまま離すと Chrome は「はじいた」とみなし、直後のタップを捨てる
      await sleep(100);
      await point('move', to);
      await point('up', to);
    },
    /** キーを1回押す */
    key: async (key, shift = false) => {
      const [windowsVirtualKeyCode, text] = KEYS[key];
      const base = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode, modifiers: shift ? 8 : 0 };
      await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...base });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    },
    undoKey: async () => {
      for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
    },
    capture: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'jpeg', quality: 70 })).data, 'base64'),
    goto: (url) => send('Page.navigate', { url }),
    reload: () => send('Page.reload'),
    /** フォーカスのある欄に、文字を入れる */
    type: (text) => send('Input.insertText', { text }),
    /** これから開くページで、最初に動かす */
    atStart: (fn) => send('Page.addScriptToEvaluateOnNewDocument', { source: `(${fn})()` }),
  };
}

/** ページを1つ開き、人と同じ入力（マウスか指）で操作する道具を返す */
async function openPage(browser, view, slow = 1) {
  const page = await browser.openPage(view);
  const { run } = page;
  /** 条件が成り立つまで待つ */
  const until = async (what, fn, ...params) => {
    const end = Date.now() + 5000 * slow;
    let error = '';
    for (;;) {
      // ページの切り替わりの途中では失敗することがあるので、時間いっぱいまで試す
      const v = await run(fn, ...params).catch((e) => void (error = `、${e.message}`));
      if (v) return v;
      if (Date.now() > end) throw new Fail(`${what}（${5 * slow}秒待っても変わらない${error}）`);
      await sleep(30);
    }
  };
  /** 見える位置まで動かして、本当に押せる場所か（何かに隠れていないか）を確かめてから押す */
  const tap = async (what, selector, text, block = 'center') => {
    const at = await run(
      async (selector, text, block) => {
        const el = [...document.querySelectorAll(selector)].find((e) => !text || (e.title || e.textContent.trim()) === text);
        if (!el) return { error: '見つからない' };
        if (el.disabled) return { error: '押せない状態になっている' };
        // 採点のあとは、結果が見える位置まで画面がゆっくり動く。動いている間は押さず、止まるまで待つ
        const place = async () => {
          el.scrollIntoView({ block, behavior: 'instant' });
          const { top } = el.getBoundingClientRect();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return el.getBoundingClientRect().top === top;
        };
        for (let i = 0; i < 60 && !(await place()); i++);
        const r = el.getBoundingClientRect();
        const p = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        const top = document.elementFromPoint(p.x, p.y);
        if (!top || !(el.contains(top) || top.contains(el))) return { error: `ほかのもの（${top ? `${top.tagName.toLowerCase()}.${top.getAttribute('class') ?? ''}` : '画面の外'}）に隠れて押せない` };
        return p;
      },
      selector,
      text,
      block,
    );
    if (at.error) throw new Fail(`${what}が${at.error}`);
    await page.press(at);
  };
  const shot = async (file) => {
    const image = await page.capture();
    await mkdir(args.out, { recursive: true });
    await writeFile(path.join(args.out, file), image);
    return path.join(args.out, file);
  };
  return { ...page, until, tap, shot };
}

// ---- 作図から採点まで ----

const NODES = 'svg.canvas.editable rect.node-box';
const FRAMES = 'svg.canvas.editable g:not(.given) > .frame > .frame-box';
const EDGES = 'svg.canvas.editable line.edge:not(.drawing)';
const count = (selector) => document.querySelectorAll(selector).length;

/** 確かめることを順に試して、結果をためる。失敗したら pages（名前とページ）の画面を残す。続けられない失敗なら、そこから先は試さない */
function steps(pages) {
  const results = [];
  let stopped = false;
  const step = async (name, fn, { keepGoing = false } = {}) => {
    if (stopped) return results.push({ name, state: 'skip' });
    try {
      results.push({ name, state: 'ok', note: await fn() });
    } catch (e) {
      stopped = !keepGoing;
      const files = await Promise.all(Object.entries(pages).map(([key, page]) => page.shot(`${key}-ng${results.length + 1}.jpg`).catch(() => '撮れなかった')));
      results.push({ name, state: 'ng', note: `${e.message.split('\n')[0]}（画面: ${files.join('、')}）` });
    }
  };
  return { results, step };
}

async function openProblem(page, problem) {
  await page.tap(`お題「${problem.title}」`, `a.problem[href$="/p/${problem.id}"]`);
  await page.until('お題の画面が開かない', (t) => document.querySelector('.practice h1')?.textContent === t, problem.title);
}

async function flow(page, view, url, shared, problem) {
  const { nodes: all, edges } = problem.modelAnswer;
  // 枠（VPCなど）はアイコンと分けて数える
  const nodes = all.filter((n) => !shared.isFrame(n));
  const frames = all.filter(shared.isFrame);
  const score = (edges) => shared.scoreDiagram({ nodes: all, edges }, problem.checks);
  // 1本足りない図も採点するため、外すと点が下がる矢印を最後に引く
  const last = edges.findLast((e) => score(edges.filter((x) => x !== e)).passed < problem.checks.length);
  const partial = edges.filter((e) => e !== last);
  const { results, step } = steps({ [`${problem.id}-${view.id}`]: page });
  const connect = async (e) => {
    const [from, to] = [e.from, e.to].map((id) => nodes.findIndex((n) => n.id === id));
    const label = `${shared.findService(nodes[from].serviceId).short} → ${shared.findService(nodes[to].serviceId).short}`;
    const before = await page.run(count, EDGES);
    const at = await page.run(
      async (NODES, from, to) => {
        const svg = document.querySelector('svg.canvas.editable');
        svg.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const mid = (el) => ((r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }))(el.getBoundingClientRect());
        const points = [mid(svg.querySelectorAll('circle.handle-connect')[from]), mid(document.querySelectorAll(NODES)[to])];
        return points.every((p) => svg.contains(document.elementFromPoint(p.x, p.y))) ? points : null;
      },
      NODES, from, to,
    );
    if (!at) throw new Fail(`${label} のアイコンが、図の見えている範囲にない`);
    await page.drag(...at);
    await page.until(`${label} の矢印が増えない`, (s, n) => document.querySelectorAll(s).length === n, EDGES, before + 1);
  };
  /** 1手戻す。PCはキー、スマホはボタンで */
  const undoOnce = async () => {
    if (view.touch) return page.tap('「元に戻す」', '.undo-controls [aria-label="元に戻す"]');
    return page.undoKey();
  };
  const grade = async (want) => {
    // ボタンが画面のいちばん下にあるとき（結果が隠れる位置）に押す
    await page.tap('「採点する」', '.actions button', '採点する', 'end');
    const got = await page.until('採点の結果が出ない', () => {
      const r = document.querySelector('.result:not(.stale)');
      return r && { score: Number(r.querySelector('.score-value b').textContent), ng: [...r.querySelectorAll('.checklist .ng')].map((e) => e.querySelector('.hint')?.textContent ?? ''), ok: r.querySelectorAll('.checklist .ok').length };
    });
    if (got.score !== want.score || got.ok !== want.passed || got.ng.length !== want.total - want.passed)
      throw new Fail(`画面は${got.score}点（満たした${got.ok}・足りない${got.ng.length}）、採点ロジックでは${want.score}点（${want.passed}・${want.total - want.passed}）`);
    if (got.ng.some((h) => !h)) throw new Fail('足りない項目に、理由のひとことが出ていない');
    await page.until('点数が画面の中に見えない', async () => {
      const at = () => document.querySelector('.result .score').getBoundingClientRect();
      const before = at().top;
      await new Promise((r) => setTimeout(r, 100));
      const r = at();
      return r.top === before && r.top >= 0 && r.bottom <= innerHeight; // 動き終わってから見る
    });
    return `${got.score}点`;
  };
  const noOverflow = () =>
    page.run((w) => document.documentElement.scrollWidth - w, view.width).then((over) => {
      if (over > 0) throw new Fail(`横に${over}pxはみ出している`);
    });

  await step('一覧が出る', async () => {
    await page.goto(url);
    await page.until(`お題が${shared.PROBLEMS.length}問並ばない`, (n) => document.querySelectorAll('a.problem').length === n, shared.PROBLEMS.length);
    if (args.shots) await page.shot(`${problem.id}-${view.id}-1-list.jpg`);
    return `${shared.PROBLEMS.length}問`;
  });
  await step('一覧が横にはみ出さない', noOverflow, { keepGoing: true });
  await step('初めての人に、最初の1問への案内が出る', async () => {
    const first = await page.run(() => document.querySelector('.first a.button')?.getAttribute('href'));
    if (!shared.PROBLEMS.some((p) => first?.endsWith(`/p/${p.id}`))) throw new Fail('案内のボタンが無いか、行き先のお題が無い');
  }, { keepGoing: true });
  await step('一覧を絞ると数が合い、読み込み直しても、お題から戻っても同じになる', async () => {
    const wanted = shared.PROBLEMS.filter((p) => p.difficulty === problem.difficulty && p.field === problem.field);
    const same = (search, n, total) =>
      location.pathname + location.search === search && document.querySelectorAll('.problem-list a[href^="/p/"]').length === n && document.querySelector('.filter-result p')?.textContent === `${total}問のうち${n}問`;
    const search = `/?level=${problem.difficulty}&field=${problem.field}&unsolved=1`;
    const check = (what) => page.until(`${what}、URL・お題・数のどれかが違う`, same, search, wanted.length, shared.PROBLEMS.length);
    // 選ぶ欄の一覧は端末の部品で、ページの中からは押せないので、選んだ結果だけを伝える
    for (const [i, value] of [String(problem.difficulty), problem.field].entries())
      await page.run((i, value) => {
        const select = document.querySelectorAll('.filters select')[i];
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }, i, value);
    await page.tap('「まだ解いていないものだけ」', '.filters .option');
    await check('絞ったのに');
    await page.reload();
    await check('読み込み直すと');
    await openProblem(page, problem);
    await page.run(() => history.back());
    await check('「戻る」で戻ると');
    await openProblem(page, problem);
    await page.tap('画面の上の題名', '.brand');
    await check('題名で戻ると');
    await page.tap('「条件を外す」', '.filter-result button');
    await page.until('条件を外しても、全部のお題に戻らない', (n) => location.search === '' && document.querySelectorAll('a.problem').length === n, shared.PROBLEMS.length);
    return `${wanted.length}問`;
  });
  await step('お題を開く', () => openProblem(page, problem));
  await step('アイコンを置き、オプションを選ぶ', async () => {
    for (const [i, n] of frames.entries()) {
      const s = shared.findService(n.serviceId);
      await page.tap(`枠「${s.short}」`, '.palette-item', s.name);
      await page.until(`「${s.short}」を押しても枠が増えない`, (sel, n) => document.querySelectorAll(sel).length === n, FRAMES, i + 1);
    }
    for (const [i, n] of nodes.entries()) {
      const s = shared.findService(n.serviceId);
      await page.tap(`サービス「${s.short}」`, '.palette-item', s.name);
      await page.until(`「${s.short}」を押してもアイコンが増えない`, (sel, n) => document.querySelectorAll(sel).length === n, NODES, i + 1);
      for (const o of s.options.filter((o) => n.options[o.id])) {
        await page.tap(`オプション「${o.label}」`, '.inspector label.option', o.label);
        await page.until(`オプション「${o.label}」にチェックが付かない`, (t) => [...document.querySelectorAll('.inspector label.option')].some((e) => e.textContent.trim() === t && e.querySelector('input').checked), o.label);
      }
    }
    return `${nodes.length}個${frames.length > 0 ? `と、枠${frames.length}個` : ''}`;
  });
  await step('動かしたアイコンが、1回の「元に戻す」で元の場所に戻る', async () => {
    const at = await page.run(async (NODES) => {
      const el = document.querySelector(NODES);
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, place: `${el.getAttribute('x')},${el.getAttribute('y')}` };
    }, NODES);
    const place = (sel, was, same) => {
      const el = document.querySelector(sel);
      return (`${el.getAttribute('x')},${el.getAttribute('y')}` === was) === same;
    };
    await page.drag(at, { x: at.x + 30, y: at.y + 24 });
    await page.until('ドラッグしてもアイコンが動かない', place, NODES, at.place, false);
    await undoOnce();
    await page.until('元の場所に戻らない', place, NODES, at.place, true);
  });
  if (frames.length > 0) await step('アイコンを、枠の中へドラッグする', async () => {
    const around = new Map(nodes.map((n) => [n.id, shared.frameAround({ nodes: all }, n)]));
    const inside = nodes.filter((n) => around.get(n.id));
    for (const n of inside) {
      const f = around.get(n.id);
      const mates = inside.filter((m) => around.get(m.id) === f);
      // 同じ種類の枠は、左からの順番で見分ける
      const rank = frames.filter((x) => x.serviceId === f.serviceId).sort((a, b) => a.x - b.x).indexOf(f);
      const at = await page.run(
        async (NODES, i, kind, rank, slot, total) => {
          const svg = document.querySelector('svg.canvas.editable');
          svg.scrollIntoView({ block: 'center', behavior: 'instant' });
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const boxes = (kind) => [...svg.querySelectorAll(`g:not(.given) > .frame${kind} > .frame-box`)].map((e) => e.getBoundingClientRect()).sort((a, b) => a.x - b.x);
          const r = svg.querySelectorAll('rect.node-box')[i].getBoundingClientRect();
          const f = boxes(`.${kind}`)[rank];
          // VPC に直接置くものは、サブネットの左の空いている所へ
          const right = Math.min(f.right, ...(kind === 'vpc' ? [...boxes('.public-subnet'), ...boxes('.private-subnet')].map((b) => b.x) : []));
          const bar = f.height * 0.1;
          return [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }, { x: (f.x + right) / 2, y: f.y + bar + ((f.height - bar) * (slot + 0.5)) / total }];
        },
        NODES, nodes.indexOf(n), f.serviceId, rank, mates.indexOf(n), mates.length,
      );
      await page.drag(...at);
    }
    return `${inside.length}個`;
  });
  await step('矢印を引く', async () => {
    for (const e of partial) await connect(e);
    return `${partial.length}本`;
  });
  await step('足りない図を採点すると、理由が出る', () => grade(score(partial)));
  await step('図を直しても、理由が残り、前の結果だと分かる', async () => {
    await connect(last);
    const at = await page.until('前の採点結果だと分かる形で残っていない', () => {
      const r = document.querySelector('.result.stale');
      if (!r?.querySelector('.ng .hint') || !r.querySelector('h2').textContent.includes('前の')) return null;
      const [a, b] = [r, document.querySelector('svg.canvas.editable')].map((e) => e.getBoundingClientRect());
      return { beside: a.left >= b.right && a.top < b.bottom && a.bottom <= b.bottom + 2, below: a.top >= b.bottom };
    });
    if (!(view.touch ? at.below : at.beside)) throw new Fail(`結果が図の${view.touch ? '下' : '横'}に出ていない`);
  });
  await step('矢印を「元に戻す」「やり直す」と、図も採点の結果もその時のものになる', async () => {
    await undoOnce();
    await page.until('矢印が1本減って、採点した図に戻らない', (s, n) => document.querySelectorAll(s).length === n && Boolean(document.querySelector('.result:not(.stale)')), EDGES, partial.length);
    await page.tap('「やり直す」', '.undo-controls [aria-label="やり直す"]');
    await page.until('矢印が戻らない', (s, n) => document.querySelectorAll(s).length === n && Boolean(document.querySelector('.result.stale')), EDGES, edges.length);
  });
  await step('「図を消す」で消した図が、「元に戻す」で全部戻る', async () => {
    // 確認には「はい」と答える
    await page.run(() => void (window.confirm = () => true));
    await page.tap('「図を消す」', '.actions button', '図を消す');
    await page.until('図が消えない', (s) => document.querySelectorAll(s).length === 0, NODES);
    await undoOnce();
    await page.until('アイコンか矢印の数が、消す前と違う', (ns, es, n, e) => document.querySelectorAll(ns).length === n && document.querySelectorAll(es).length === e, NODES, EDGES, nodes.length, edges.length);
    await page.until('枠の数が、消す前と違う', (s, n) => document.querySelectorAll(s).length === n, FRAMES, frames.length);
  });
  await step('読み込み直しても、描いた図が残る', async () => {
    await sleep(400); // 図の保存は、手が止まって0.3秒後
    await page.reload();
    await page.until('アイコンか矢印の数が変わった', (ns, es, n, e) => document.querySelectorAll(ns).length === n && document.querySelectorAll(es).length === e, NODES, EDGES, nodes.length, edges.length);
  });
  await step('前の形のURL（/#/p/…）でも、同じお題が、描いた図のまま開く', async () => {
    await page.goto(`${url}#/p/${problem.id}`);
    await page.until('URLか題名が、お題のものにならない', (id, t) => location.pathname === `/p/${id}` && !location.hash && document.title.startsWith(t) && document.querySelector('link[rel=canonical]')?.href.endsWith(`/p/${id}`), problem.id, problem.title);
    await page.until('アイコンか矢印の数が変わった', (ns, es, n, e) => document.querySelectorAll(ns).length === n && document.querySelectorAll(es).length === e, NODES, EDGES, nodes.length, edges.length);
  });
  await step('「画像で保存」で、図の画像ができる', async () => {
    // PCはダウンロード、スマホは iPhone と名乗って共有の画面に、渡されたファイルを受け取る
    await page.run((iphone) => {
      window.verifySaved = null;
      let start = 0;
      addEventListener('click', () => (start = performance.now()), { once: true, capture: true });
      const got = (how, name, blob) => (window.verifySaved = { how, name, blob, ms: Math.round(performance.now() - start) });
      if (iphone) {
        const fake = { userAgent: 'iPhone', canShare: () => true, share: async ({ files }) => got('共有', files[0].name, files[0]) };
        for (const [k, value] of Object.entries(fake)) Object.defineProperty(navigator, k, { value, configurable: true });
        return;
      }
      // 公開中のサイトでは CSP で blob: を読みに行けないので、URL を作るときに中身を受け取る
      let blob;
      const { createObjectURL } = URL;
      URL.createObjectURL = (b) => ((blob = b), (URL.createObjectURL = createObjectURL), URL.createObjectURL(b));
      HTMLAnchorElement.prototype.click = function () { got('ダウンロード', this.download, blob); };
    }, view.touch);
    await page.tap('「画像で保存」', '.actions button', '画像で保存');
    const got = await page.until('画像が渡されない', async () => {
      if (!window.verifySaved) return null;
      const { how, name, blob, ms } = window.verifySaved;
      const image = await createImageBitmap(blob);
      const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, image.width, image.height);
      let colored = 0; // アイコンの色の画素。文字と線はほぼ無彩色なので、アイコンが抜けると0に近くなる
      for (let i = 0; i < data.length; i += 4) if (Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) > 100) colored++;
      return { how, name, ms, type: blob.type, kb: Math.round(blob.size / 1024), width: image.width, height: image.height, colored };
    });
    // 後の項目に影響しないよう、差し替えたものを戻す
    await page.run((iphone) => (iphone ? ['userAgent', 'canShare', 'share'].forEach((k) => delete navigator[k]) : void delete HTMLAnchorElement.prototype.click), view.touch);
    if (got.how !== (view.touch ? '共有' : 'ダウンロード')) throw new Fail(`${got.how}で渡された`);
    if (got.name !== `${problem.title}.png` || got.type !== 'image/png') throw new Fail(`ファイルが「${got.name}」（${got.type}）`);
    if (got.width < 1280 || got.colored < 1000) throw new Fail(`幅${got.width}px、アイコンの色の画素が${got.colored}個しかない`);
    return `${got.how}、${got.width}×${got.height}、${got.kb}KB、${got.ms}ms`;
  });
  await step('完成した図を採点すると、満点になる', async () => {
    const got = await grade({ score: 100, passed: problem.checks.length, total: problem.checks.length });
    if (args.shots) await page.shot(`${problem.id}-${view.id}-2-result.jpg`);
    return got;
  });
  await step('お題の画面が横にはみ出さない', noOverflow, { keepGoing: true });
  await step('一覧に戻ると、最高点が出て、最初の1問への案内が消える', async () => {
    await page.tap('アプリの名前', 'a.brand');
    const got = await page.until('一覧に戻らない', (id) => {
      const row = document.querySelector(`a.problem[href$="/p/${id}"]`);
      return row && { best: row.querySelector('.best')?.textContent ?? '', first: Boolean(document.querySelector('.first')) };
    }, problem.id);
    if (got.best !== '最高 100点') throw new Fail(`最高点の表示が「${got.best}」`);
    if (got.first) throw new Fail('解いたあとも、最初の1問への案内が出ている');
    if (args.shots) await page.shot(`${problem.id}-${view.id}-3-list.jpg`);
  });
  await step('ブラウザの「戻る」で、お題に戻る', async () => {
    await page.run(() => history.back());
    await page.until('お題の画面に戻らない', (t) => document.querySelector('.practice h1')?.textContent === t && document.title.startsWith(t), problem.title);
  });
  const errors = [...new Set(page.errors)].slice(0, 3).join(' ／ ');
  results.push({ name: '画面の裏でエラーが出ていない', state: errors ? 'ng' : 'ok', note: errors });
  return results;
}

/** ログインした人の動きを、PCとスマホの2つの端末で確かめる（account.mjs） */
async function account(shared) {
  const [pc, phone] = await Promise.all(['pc', 'phone'].map(async (id) => {
    const page = await openPage(browser, viewOf(id));
    await page.atStart(toFakeCognito);
    return page;
  }));
  const { results, step } = steps({ 'account-pc': pc, 'account-phone': phone });
  await accountFlow({ pc, phone, url: site.url, shared, problem: shared.findProblem('static-site'), step, openProblem, Fail });
  // 両方の端末で描いたときに保存を断られる（409）のは、正しい動き
  const errors = [...new Set([...pc.errors, ...phone.errors])].filter((e) => !/status of 409 .*\/api\/drafts\//.test(e)).slice(0, 3).join(' ／ ');
  results.push({ name: '画面の裏でエラーが出ていない', state: errors ? 'ng' : 'ok', note: errors });
  return results;
}

// ---- 速さ ----

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** 押してから、条件を満たした画面が描かれるまでの時間（ミリ秒）。ページの中で測るので、操作を送る時間は入らない */
const watch = (page, fn, ...params) =>
  page.run(
    (src, params) => {
      const done = (0, eval)(`(${src})`);
      window.verifyTime = new Promise((resolve) => {
        addEventListener('click', (e) => {
          const look = () => (done(...params) ? setTimeout(() => resolve(performance.now() - e.timeStamp)) : requestAnimationFrame(look));
          requestAnimationFrame(look);
        }, { once: true, capture: true });
      });
    },
    String(fn),
    params,
  );
const elapsed = async (page, what) => {
  const ms = await page.run(() => Promise.race([window.verifyTime, new Promise((r) => setTimeout(() => r(null), 10000))]));
  if (ms === null) throw new Fail(`${what}（10秒待っても終わらない）`);
  return ms;
};

async function measure(page, view, url, shared) {
  const size = (p) => p.modelAnswer.nodes.length + p.modelAnswer.edges.length + p.checks.length;
  const problem = shared.PROBLEMS.reduce((a, b) => (size(b) > size(a) ? b : a));
  const draft = JSON.stringify(problem.modelAnswer);
  const times = { first: [], open: [], place: [], result: [], settled: [] };
  await page.send('Emulation.setCPUThrottlingRate', { rate: view.cpu });
  const bytes = (view.mbps * 1024 * 1024) / 8;
  await page.send('Network.emulateNetworkConditions', { offline: false, latency: view.rtt, downloadThroughput: bytes, uploadThroughput: bytes });
  for (let i = 0; i < 5; i++) {
    await page.send('Network.clearBrowserCache');
    await page.send('Page.navigate', { url: `${url}?${i}` });
    await page.until('一覧が出ない', () => Boolean(document.querySelector('a.problem')));
    await sleep(500);
    times.first.push(
      await page.run(() => new Promise((r) => new PerformanceObserver((l) => r(l.getEntries().at(-1).startTime)).observe({ type: 'largest-contentful-paint', buffered: true }))),
    );
    // 前の回に採点した図と同じだと白紙から始まるので、採点した記録は消しておく
    await page.run((id, v) => (localStorage.removeItem(`dojo:graded:${id}`), localStorage.setItem(`dojo:draft:${id}`, v)), problem.id, draft);

    await watch(page, () => document.querySelector('.practice h1'));
    await openProblem(page, problem);
    times.open.push(await elapsed(page, 'お題の画面が出ない'));

    // 結果が出た時刻と、画面が動き終わって点数が読める時刻の両方を測る
    await watch(page, () => {
      const r = document.querySelector('.result .score')?.getBoundingClientRect();
      if (!r) return false;
      window.verifyShown ??= performance.now();
      const still = window.verifyTop === r.top;
      window.verifyTop = r.top;
      return still && r.top >= 0 && r.bottom <= innerHeight;
    });
    await page.run(() => addEventListener('click', (e) => (window.verifyClick = e.timeStamp), { once: true, capture: true }));
    await page.tap('「採点する」', '.actions button', '採点する', 'end');
    times.settled.push(await elapsed(page, '採点の結果が画面の中に出ない'));
    times.result.push(await page.run(() => window.verifyShown - window.verifyClick));

    await watch(page, (s, n) => document.querySelectorAll(s).length === n, NODES, problem.modelAnswer.nodes.length + 1);
    await page.tap('サービス', '.palette-item');
    times.place.push(await elapsed(page, 'アイコンが置かれない'));
  }
  const row = (name, key) => ({ name, median: Math.round(median(times[key])), max: Math.round(Math.max(...times[key])), goal: GOALS[key] });
  return {
    problem,
    rows: [
      row('サイトを開いてから、一覧が出るまで', 'first'),
      row('お題を押してから、お題の画面が出るまで', 'open'),
      row('サービスを押してから、図に置かれるまで', 'place'),
      row('「採点する」を押してから、結果が出るまで', 'result'),
      row('　同じく、画面が動き終わって点数が読めるまで', 'settled'),
    ],
  };
}

// ---- 実行 ----

if (!['chrome', 'webkit'].includes(args.browser)) throw new Error('--browser は chrome / webkit のどちらか');
const webkit = args.browser === 'webkit';
if (webkit && (args.speed || args.layout || args.pictures || args.live)) throw new Error('--browser webkit は、作図から採点までと、ログインした人の動きだけを試す');
if (args.view !== 'all' && !Object.hasOwn(VIEWS, args.view)) throw new Error('--view は pc / phone / all のどれか');
// WebKit は iPhone の代わりなので、作図から採点まではスマホの幅だけでよい
const ids = args.view !== 'all' ? [args.view] : webkit ? ['phone'] : Object.keys(VIEWS);
const live = args.live && new URL(args.live);
if (live && live.protocol !== 'https:') throw new Error('--live には https:// で始まるアドレスを渡す');
// ログインした人の動きは2つの端末を使うので、片方の幅だけのときは試さない。公開中のサイトには、だれとしてもログインしない
const withAccount = !live && args.view === 'all' && !args.speed && !args.layout && !args.pictures;
/** 試す幅。WebKit のスマホは、iPhone の大きさにする */
const viewOf = (id) => ({ id, ...VIEWS[id], ...(webkit && id === 'phone' ? { name: 'iPhone', ...browser.phoneSize } : {}) });
const mark = { ok: 'OK', ng: 'NG', skip: '--' };
const work = await mkdtemp(path.join(tmpdir(), 'verify-'));
let site;
let browser;
let failed = 0;

/** 同時に動かす数を決めて、順に片付ける */
async function pool(size, jobs) {
  const out = [];
  const queue = [...jobs.entries()];
  await Promise.all(Array.from({ length: size }, async () => {
    for (let job; (job = queue.shift()); ) out[job[0]] = await job[1]();
  }));
  return out;
}

async function showSpeed(shared) {
  // 速さは互いに邪魔しないよう、1つずつ測る
  for (const id of ids) {
    const view = { id, ...VIEWS[id] };
    const once = async () => measure(await openPage(browser, view, 4), view, site.url, shared);
    const slow = (out) => out.rows.filter((r) => r.goal && r.median > r.goal);
    let out = await once();
    // 測るたびに揺れるので、目標より遅いときはもう一度測ってから決める
    const again = args.strict && slow(out).length > 0;
    if (again) out = await once();
    console.log(`\n■ ${view.name}（${view.width}×${view.height}、${view.mbps}Mbps・往復${view.rtt}ms、CPU ${view.cpu === 1 ? 'そのまま' : `1/${view.cpu}`}） お題: ${out.problem.title}${again ? '（目標より遅かったので測り直した結果）' : ''}`);
    for (const r of out.rows) {
      const goal = r.goal ? `、目標 ${r.goal}ms ${r.median <= r.goal ? '以内' : '【目標より遅い】'}` : '';
      console.log(`  ${r.name}: ${r.median}ms（5回の中央値。いちばん遅い回 ${r.max}ms${goal}）`);
    }
    if (args.strict) failed += slow(out).length;
  }
}

async function showLayout(shared) {
  for (const { view, count, problems } of await checkLayouts((view) => openPage(browser, view, 2), site.url, shared)) {
    console.log(`\n■ 幅${view.width}px: ${count}画面${problems.length ? '' : ' OK'}`);
    for (const p of problems) console.log(`  NG ${p}`);
    failed += problems.length;
  }
}

/** 写真を1つのファイルにまとめて残す。比べるのは compare.mjs */
async function savePictures(shared) {
  const views = ids.map((id) => ({ id, ...VIEWS[id] }));
  const pictures = await takePictures((view) => openPage(browser, view, 1), views, site.url, shared);
  if (args.against) await markDiffs(await openPage(browser, VIEWS.pc), JSON.parse(await readFile(args.against, 'utf8')), pictures);
  await writeFile(args.pictures, JSON.stringify(pictures));
  const lost = pictures.filter((p) => p.error);
  console.log(`写真 ${pictures.length - lost.length}枚: ${args.pictures}`);
  for (const p of lost) console.log(`  撮れなかった ${p.name}: ${p.error}`);
}

async function showFlow(shared) {
  const problems = args.problem === 'all' ? shared.PROBLEMS : [shared.findProblem(args.problem)];
  if (!problems[0]) throw new Error(`お題がありません: ${args.problem}（${shared.PROBLEMS.map((p) => p.id).join(', ')}）`);
  const jobs = problems.flatMap((problem) => ids.map((id) => async () => {
    const view = viewOf(id);
    const page = await openPage(browser, view, live ? 4 : 1);
    return { title: `${webkit ? 'WebKit・' : ''}${view.name}（${view.width}×${view.height}） お題: ${problem.title}`, out: await flow(page, view, site.url, shared, problem) };
  }));
  // 押すだけの操作は幅ごとに、キーボードだけの操作は1つの幅で。公開中のサイトでは、上の操作だけにする
  if (!live) for (const [way, id] of [...ids.map((id) => ['press', id]), ['key', ids[0]]]) jobs.push(async () => {
    const view = viewOf(id);
    const page = await openPage(browser, view);
    const { results, step } = steps({ [`no-drag-${way}-${id}`]: page });
    await noDragFlow({ page, way, url: site.url, shared, step, Fail });
    return { title: `${webkit ? 'WebKit・' : ''}${view.name} ドラッグしない操作（${way === 'key' ? 'キーボードだけ' : '押すだけ'}）`, out: results };
  });
  if (withAccount) jobs.push(async () => ({ title: `${webkit ? 'WebKit・' : ''}ログインした人（PCとスマホの2つの端末）`, out: await account(shared) }));
  for (const { title, out } of await pool(4, jobs)) {
    const ng = out.filter((r) => r.state === 'ng').length;
    console.log(`\n■ ${title}`);
    // 全問のときは、だめだったお題だけ細かく出す
    if (problems.length > 1 && ng === 0) console.log(`  OK ${out.length}項目`);
    else for (const r of out) console.log(`  ${mark[r.state]} ${r.name}${r.state === 'skip' ? '（前の失敗のため未確認）' : r.note ? `: ${r.note}` : ''}`);
    failed += ng;
  }
}

/** 公開中のサイトの返事。画面からは分からない、守りの設定（CSP など）が外れていないかも見る */
async function showLive() {
  const res = await fetch(live, { redirect: 'manual', signal: AbortSignal.timeout(20000) }).catch((e) => ({ status: `つながらない（${e.cause?.code ?? e.message}）`, headers: new Headers() }));
  const missing = ['content-security-policy', 'strict-transport-security', 'x-content-type-options'].filter((h) => !res.headers.get(h));
  // お題のURL、共有の画像、無いページは、CloudFront の設定に左右されるので、本物で確かめる
  const get = async (path) => {
    const r = await fetch(new URL(path, live), { redirect: 'manual', signal: AbortSignal.timeout(20000) }).catch(() => null);
    return { status: r?.status ?? 0, type: r?.headers.get('content-type') ?? '', body: r ? await r.text() : '' };
  };
  const [problem, image, none] = await Promise.all([get('/p/static-site'), get('/og.png'), get('/p/no-such-problem')]);
  const shared = problem.body.includes('/p/static-site"') && problem.body.includes('og:image');
  const rows = [
    { name: 'サイトが返事をする', ok: res.status === 200, note: String(res.status) },
    { name: '守りの設定（CSP など）が付いている', ok: missing.length === 0, note: missing.length ? `${missing.join('、')} がない` : '' },
    { name: 'お題のURLを直接開くと、そのお題の題名と画像が書いてある', ok: problem.status === 200 && shared, note: String(problem.status) },
    { name: '共有の画像が開ける', ok: image.status === 200 && image.type === 'image/png', note: `${image.status} ${image.type}` },
    { name: '無いページには 404 を返す', ok: none.status === 404 && none.body.includes('ページが見つかりません'), note: String(none.status) },
  ];
  console.log(`\n■ 公開中のサイト（${live.host}）`);
  for (const r of rows) console.log(`  ${r.ok ? 'OK' : 'NG'} ${r.name}${r.note ? `: ${r.note}` : ''}`);
  failed += rows.filter((r) => !r.ok).length;
}

try {
  if (live) await showLive();
  const starting = webkit ? launchWebKit() : launch(path.join(work, 'profile'), live?.hostname);
  starting.catch(() => {});
  const { shared, api } = await prepare(path.join(work, 'dist'), withAccount);
  browser = await starting;
  site = live ? { url: live.href, close: () => {} } : await serve(path.join(work, 'dist'), api && fakeBackend(api.createHandler, CLIENT_ID));
  if (args.speed) await showSpeed(shared);
  else if (args.layout) await showLayout(shared);
  else if (args.pictures) await savePictures(shared);
  else await showFlow(shared);
  if (site.counted?.()) {
    console.log(`\nNG 自動テストの閲覧を、お題ごとの人数に${site.counted()}回送った`);
    failed++;
  }
  if (!args.pictures && (!args.speed || args.strict)) console.log(failed ? `\n失敗 ${failed}件` : '\nすべてOK');
  if (args.shots) console.log(`画面の写真: ${args.out}`);
} catch (e) {
  if (!(e instanceof Fail)) throw e;
  console.log(`失敗: ${e.message}`);
  failed = 1;
} finally {
  await browser?.close();
  site?.close();
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
process.exit(failed ? 1 : 0);
