// 画面の崩れを探す（verify.mjs --layout）。いろいろな画面を、いろいろな幅で開いて、位置と大きさを計算で確かめる。
// 同じ画面を写真に撮って、変更の前と後を比べるのにも使う（verify.mjs --pictures、compare.mjs）。

/** 小さいスマホから、PC の広い画面まで。860px と 480px で並びが変わる（styles.css） */
const WIDTHS = [
  { width: 320, height: 568, touch: true },
  { width: 390, height: 844, touch: true },
  { width: 768, height: 1024, touch: true },
  { width: 1024, height: 768, touch: false },
  { width: 1440, height: 900, touch: false },
];

/** ページの中で動かす。崩れている所を、見つけた順に文で返す */
function findBroken(width) {
  const found = [];
  const root = document.querySelector('dialog[open]') ?? document.body;
  const shown = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const name = (el) => {
    const text = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('src') || '').trim().replace(/\s+/g, ' ');
    return `${el.tagName.toLowerCase()}${el.classList[0] ? `.${el.classList[0]}` : ''}「${text.length > 24 ? `${text.slice(0, 24)}…` : text}」`;
  };
  /** 横に動かして見る場所の中なら、画面の外にあってよい */
  const inScroller = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth) return true;
    return false;
  };

  /** 縦に動かして見る場所の中なら、いま見えている上下の範囲（隠れている文字は、下の文字と重なって見えない） */
  const visibleArea = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p.getBoundingClientRect();
    return { top: -Infinity, bottom: Infinity };
  };

  const over = document.documentElement.scrollWidth - width;
  if (over > 0) found.push(`画面が横に${over}pxはみ出している`);

  const elements = [...root.querySelectorAll('*')].filter((el) => !el.closest('svg') && shown(el));
  for (const el of elements) {
    const r = el.getBoundingClientRect();
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    const isControl = el.matches('button, input, textarea, select, summary, a');
    if ((hasText || isControl || el.matches('img')) && r.width > 0 && (r.right > width + 1 || r.left < -1) && !inScroller(el)) found.push(`${name(el)} が画面の外に出ている`);
    if (el.matches('img') && el.complete && el.naturalWidth === 0) found.push(`${name(el)} の画像が出ていない`);
    const style = getComputedStyle(el);
    const hidesX = /hidden|clip/.test(style.overflowX) && style.textOverflow !== 'ellipsis';
    // 入力欄は、長い文字を中で動かして見るもの
    const cut = !el.matches('input, textarea') && (hidesX || el.matches('button, a.button')) && style.display !== 'inline' && el.scrollWidth > el.clientWidth + 1;
    const cutY = !el.matches('input, textarea') && /hidden|clip/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
    if (cut || cutY) found.push(`${name(el)} の中身が枠に入りきらない`);
  }

  // 文字どうしの重なり。1行ごとの位置を比べる
  const lines = [];
  for (const el of elements)
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const area = visibleArea(el);
      for (const r of range.getClientRects()) if (r.width > 1 && r.bottom > area.top && r.top < area.bottom) lines.push({ el, r });
    }
  for (const [i, a] of lines.entries())
    for (const b of lines.slice(i + 1)) {
      if (a.el === b.el) continue;
      const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (x > 2 && y > 4) found.push(`${name(a.el)} と ${name(b.el)} の文字が重なっている`);
    }

  // 押すものが、ほかのものの下に隠れていないか
  for (const el of elements.filter((e) => e.matches('button, input, textarea, summary, a'))) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getClientRects()[0];
    const top = r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (r && !(top && (el.contains(top) || top.contains(el)))) found.push(`${name(el)} が ${top ? name(top) : '画面の外'} に隠れて押せない`);
  }
  window.scrollTo(0, 0);
  return [...new Set(found)];
}

/** React の入力欄に、人が書いたのと同じように文字を入れる */
function fillForm(title, requirements) {
  const set = (el, value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const [scenario, needs] = document.querySelectorAll('.custom-form textarea');
  set(document.querySelector('.custom-form input[type=text]'), title);
  set(scenario, title.repeat(3));
  set(needs, requirements);
  for (const box of document.querySelectorAll('.service-options input')) box.click();
}

const has = (selector) => Boolean(document.querySelector(selector));
const click = (selector, text) => {
  const el = [...document.querySelectorAll(selector)].find((e) => !text || e.textContent.trim().startsWith(text));
  if (!el) throw new Error(`「${text ?? selector}」が見つからない`);
  el.click();
};
const clickAll = (selector) => document.querySelectorAll(selector).forEach((e) => e.click());

/** 一覧を、難易度と「まだ解いていないものだけ」で絞る。React の選ぶ欄に、人が選んだのと同じように伝える */
const filterList = (level, unsolved) => (page) =>
  page.run((level, unsolved) => {
    const select = document.querySelector('.filters select');
    if (!select) throw new Error('絞る欄が見つからない');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, level);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const box = document.querySelector('.filters input');
    if (box.checked !== unsolved) box.click();
  }, level, unsolved);

/** 開いて確かめる画面。どれもログインしていない人の画面 */
function screens(shared) {
  // 前の形のURL（#/…）でも開けることを、ここで合わせて確かめる
  const go = (hash) => async (page) => page.run((h) => void (location.hash = h), hash);
  const long = 'とても長い題名でも崩れないか確かめるお題VeryLongUnbrokenTitleForLayoutCheck'.slice(0, 60);
  const list = [
    { name: '一覧', open: go('#/'), ready: 'a.problem' },
    { name: '一覧（絞った所）', open: filterList('2', true), ready: '.filter-result button' },
    { name: 'このアプリについて', open: go('#/about'), ready: '.about' },
    { name: '利用規約', open: go('#/terms'), ready: 'main.about a[href="/about"]' },
    { name: 'アカウント（ログイン前）', open: go('#/account'), ready: 'main h1' },
    ...shared.PROBLEMS.map((p) => ({
      name: `お題「${p.title}」（結果・模範解答・回答例を開いた所）`,
      open: async (page) => {
        // 矢印を1本減らして、満たした項目と足りない項目の両方を出す
        const draft = { nodes: p.modelAnswer.nodes, edges: p.modelAnswer.edges.slice(1) };
        await page.run((id, v) => (localStorage.removeItem(`dojo:graded:${id}`), localStorage.setItem(`dojo:draft:${id}`, v), void (location.hash = `#/p/${id}`)), p.id, JSON.stringify(draft));
        await page.until('お題の画面が開かない', (t) => document.querySelector('.practice h1')?.textContent === t, p.title);
        await page.run(click, '.actions button', '採点する');
        await page.run(click, '.actions button', '模範解答');
        await page.until('採点の結果が出ない', has, '.result');
        await page.run(clickAll, '.reasons summary');
        await page.run(clickAll, '.reason-body .actions button');
      },
      ready: '.reason-example',
    })),
    {
      name: '自分でお題を作る（何も書かずに押した所）',
      open: async (page) => {
        await go('#/new')(page);
        await page.until('お題を作る画面が開かない', has, '.custom-form');
        await page.run(click, '.custom-form button.primary');
      },
      ready: '.custom-form .error',
    },
    {
      name: '自分でお題を作る（全部選んだ所）',
      open: async (page) => {
        await page.run(fillForm, long, Array(shared.CUSTOM_LIMITS.requirements).fill('1台が故障しても止まらないようにしたい').join('\n'));
        await page.until('採点する項目が出ない', has, '.check-group input');
        await page.run(clickAll, '.check-group input');
      },
      ready: '.check-group input:checked',
    },
    { name: '作ったお題', open: (page) => page.run(click, '.custom-form button.primary'), ready: '.practice' },
    { name: '作ったお題がある一覧', open: go('#/'), ready: 'a.problem[href*="/my/"]' },
    { name: 'ログイン', open: (page) => page.run(click, '.account > button', 'ログイン'), ready: 'dialog[open] form' },
    { name: '新規登録', open: (page) => page.run(click, 'dialog[open] .link', 'はじめての方'), ready: 'dialog[open] form' },
    {
      name: 'パスワードを忘れた方',
      open: async (page) => {
        await page.run(click, 'dialog[open] .link', '登録済みの方');
        await page.until('ログインの画面に戻らない', () => [...document.querySelectorAll('dialog[open] .link')].some((e) => e.textContent.startsWith('パスワード')));
        await page.run(click, 'dialog[open] .link', 'パスワード');
      },
      ready: 'dialog[open] form',
    },
  ];
  return list;
}

/** 1つの幅で、すべての画面を順に確かめる */
async function checkWidth(open, view, url, shared) {
  const page = await open({ ...view, scale: 1 });
  await page.send('Page.navigate', { url });
  await page.until('一覧が出ない', has, 'a.problem');
  const problems = [];
  const all = screens(shared);
  for (const s of all) {
    try {
      await s.open(page);
      await page.until(`「${s.name}」が開かない`, has, s.ready);
      await page.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const found = await page.run(findBroken, view.width);
      problems.push(...found.slice(0, 5).map((f) => `${s.name}: ${f}`), ...(found.length > 5 ? [`${s.name}: ほか${found.length - 5}件`] : []));
    } catch (e) {
      problems.push(`${s.name}: ${e.message.split('\n')[0]}`);
    }
  }
  problems.push(...new Set(page.errors.map((e) => `画面の裏のエラー: ${e}`)));
  return { view, count: all.length, problems };
}

export const checkLayouts = (open, url, shared) => Promise.all(WIDTHS.map((view) => checkWidth(open, view, url, shared)));

// ---- 前と後を比べるための写真 ----

/** 写真の高さの上限（px）。スマホは2倍の細かさで撮るので、これを超えると画像にできない */
const TALL = 6000;

/** ページ全体を撮る。比べるための劣化のない PNG と、見るための軽い WebP を残す */
async function takePicture(page) {
  const [width, height] = await page.run(async () => {
    window.scrollTo(0, 0);
    const wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await wait();
    const until = Date.now() + 3000;
    while (Date.now() < until && [...document.images].some((i) => !i.complete)) await wait();
    // 採点のあとは結果の場所まで動くので、止まってから撮る
    await new Promise((r) => setTimeout(r, 300));
    window.scrollTo({ top: 0, behavior: 'instant' });
    await wait();
    // 重ねて出る窓は、見えている範囲だけを撮る
    return [innerWidth, document.querySelector('dialog[open]') ? innerHeight : document.documentElement.scrollHeight];
  });
  const clip = { x: 0, y: 0, width, height: Math.min(height, TALL), scale: 1 };
  const shoot = (options) => page.send('Page.captureScreenshot', { ...options, clip, captureBeyondViewport: true }).then((r) => r.data);
  return { png: await shoot({ format: 'png' }), image: await shoot({ format: 'webp', quality: 70 }) };
}

async function takeWidth(open, view, url, shared) {
  const page = await open(view);
  // 同時に開いているページのうち、選ばれているものだけに入力欄の枠が出る。どのページでも出るようにして、撮るたびに変わらないようにする
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.send('Page.navigate', { url });
  await page.until('一覧が出ない', has, 'a.problem');
  await page.run(() => {
    const style = document.createElement('style');
    style.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }';
    document.head.append(style);
  });
  const [first] = shared.PROBLEMS;
  const graded = shared.findProblem('ec-three-tier') ?? shared.PROBLEMS.at(-1);
  // 枠を描いて解くお題。変更前のコードに無ければ撮らない
  const framed = shared.findProblem('vpc-web-tier');
  const [list, ...rest] = screens({ ...shared, PROBLEMS: [graded, ...(framed ? [framed] : [])] });
  // 描く前の画面。はじめから枠があるお題も撮る
  const blanks = [first, graded].map((p) => ({
    name: `お題「${p.title}」（描く前）`,
    open: async (page) => {
      await page.run((id) => void (location.hash = `#/p/${id}`), p.id);
      await page.until('お題の画面が開かない', (t) => document.querySelector('.practice h1')?.textContent === t, p.title);
    },
    ready: '.practice',
  }));
  const out = [];
  for (const s of [list, ...blanks, ...rest]) {
    const name = `${s.name}・${view.name}`;
    try {
      await s.open(page);
      await page.until(`「${s.name}」が開かない`, has, s.ready);
      out.push({ name, wide: !view.touch, reach: view.scale, ...(await takePicture(page)) });
    } catch (e) {
      out.push({ name, wide: !view.touch, error: e.message.split('\n')[0] });
    }
  }
  return out;
}

/** 渡した幅ごとに、おもな画面の写真を撮る。撮れなかった画面は、理由だけを残す */
export const takePictures = async (open, views, url, shared) => (await Promise.all(views.map((view) => takeWidth(open, view, url, shared)))).flat();

/** 2枚の写真の違う点を数え、違う所を囲む四角（割合）を返す。同じ画面でも、撮るたびに文字やボタンが1px（reach 点）ほどずれることがあるので、そのくらいの差は数えない */
async function diffPng(a, b, reach) {
  const pixels = async (png) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height);
  };
  const [p, q] = await Promise.all([pixels(a), pixels(b)]);
  const [width, height] = [Math.max(p.width, q.width), Math.max(p.height, q.height)];
  /** a の点の色が、b の同じ場所とそのまわりの色の幅に収まるか */
  const near = (a, b, x, y) => [0, 1, 2].every((c) => {
    let [low, high] = [255, 0];
    for (let v = Math.max(0, y - reach); v <= Math.min(b.height - 1, y + reach); v++)
      for (let u = Math.max(0, x - reach); u <= Math.min(b.width - 1, x + reach); u++) {
        const value = b.data[(v * b.width + u) * 4 + c];
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    const value = a.data[(y * a.width + x) * 4 + c];
    return value >= low - 32 && value <= high + 32;
  });
  const box = { left: width, top: height, right: 0, bottom: 0 };
  let count = 0;
  let most = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const inside = x < p.width && y < p.height && x < q.width && y < q.height;
      const [i, j] = [(y * p.width + x) * 4, (y * q.width + x) * 4];
      const gap = inside ? Math.max(Math.abs(p.data[i] - q.data[j]), Math.abs(p.data[i + 1] - q.data[j + 1]), Math.abs(p.data[i + 2] - q.data[j + 2])) : 255;
      most = Math.max(most, gap);
      if (gap <= 32 || (inside && near(p, q, x, y) && near(q, p, x, y))) continue;
      count++;
      box.left = Math.min(box.left, x);
      box.top = Math.min(box.top, y);
      box.right = Math.max(box.right, x + 1);
      box.bottom = Math.max(box.bottom, y + 1);
    }
  return { count, most, box: [box.left / q.width, box.top / q.height, Math.min(1, box.right / q.width), Math.min(1, box.bottom / q.height)] };
}

/** 後の写真に、前の写真との違いを書き足す */
export async function markDiffs(page, before, after) {
  const old = new Map(before.map((p) => [p.name, p.png]));
  for (const p of after) if (p.png && old.get(p.name)) p.diff = p.png === old.get(p.name) ? { count: 0, most: 0 } : await page.run(diffPng, old.get(p.name), p.png, p.reach);
}
