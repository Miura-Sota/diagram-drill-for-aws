// ドラッグを使わずに、置く → 枠の中へ動かす → つなぐ → 採点 ができるかを確かめる（verify.mjs から呼ぶ）。
// way が press なら、マウスか指で押すだけ。key なら、キーボードだけで操作する。

const ICONS = 'svg.canvas.editable [data-item]:has(> .node-box)';
const FRAMES = 'svg.canvas.editable .frame[data-item]';
const EDGES = 'svg.canvas.editable .edge[data-item]';

/** 試すお題。自分で枠を置くもののうち、いちばん小さいもの */
export const noDragProblem = (shared) =>
  shared.PROBLEMS.filter((p) => p.modelAnswer.nodes.some(shared.isFrame)).sort((a, b) => a.modelAnswer.nodes.length + a.modelAnswer.edges.length - b.modelAnswer.nodes.length - b.modelAnswer.edges.length)[0];

export async function noDragFlow({ page, way, url, shared, step, Fail }) {
  const problem = noDragProblem(shared);
  const { nodes: all, edges } = problem.modelAnswer;
  const frames = all.filter(shared.isFrame);
  const nodes = all.filter((n) => !shared.isFrame(n));
  const nameOf = (n) => shared.findService(n.serviceId).short;
  const counted = (what, selector, n) => page.until(what, (s, n) => document.querySelectorAll(s).length === n, selector, n);

  /** Tab（前にあるなら Shift+Tab）だけで、そこまでフォーカスを動かす */
  const tabTo = async (what, selector, index = 0, text) => {
    for (let i = 0; i < 200; i++) {
      const go = await page.run((selector, index, text) => {
        const to = [...document.querySelectorAll(selector)].filter((e) => !text || (e.title || e.textContent.trim()) === text)[index];
        const at = document.activeElement;
        if (!to) return 'none';
        if (to === at) return 'here';
        return at !== document.body && to.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING ? 'back' : 'next';
      }, selector, index, text);
      if (go === 'here') return;
      if (go === 'none') throw new Fail(`${what}が見つからない`);
      await page.key('Tab', go === 'back');
    }
    throw new Fail(`${what}に、Tab で届かない`);
  };
  /** ボタンなどを押す */
  const push = async (what, selector, text, key = 'Enter') => {
    if (way === 'press') return page.tap(what, selector, text);
    await tabTo(what, selector, 0, text);
    await page.key(key);
  };
  /** 図の中の位置。at は、アイコンの中の割合 */
  const spot = (i, x = 0.5, y = 0.5) =>
    page.run((s, i, x, y) => {
      const r = document.querySelectorAll(s)[i].querySelector('.node-box').getBoundingClientRect();
      return { x: r.x + r.width * x, y: r.y + r.height * y };
    }, ICONS, i, x, y);
  const pressIcon = async (i, ...at) => {
    await page.run(async () => {
      document.querySelector('svg.canvas.editable').scrollIntoView({ block: 'nearest', behavior: 'instant' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    const p = await spot(i, ...at);
    if (!(await page.run(({ x, y }) => document.querySelector('svg.canvas.editable').contains(document.elementFromPoint(x, y)), p))) throw new Fail(`${nameOf(nodes[i])} が、図の見えている範囲にない`);
    await page.press(p);
  };
  const selected = (i) => page.run((s, i) => document.querySelectorAll(s)[i].getAttribute('aria-pressed') === 'true', ICONS, i);
  const choose = async (i) => {
    if (way === 'key') {
      await tabTo(nameOf(nodes[i]), ICONS, i);
      await page.key('Enter');
    } else {
      // マウスでは、上を通る矢印が先に選ばれる。人と同じく、矢印のない所を押す
      for (const at of [[0.5, 0.5], [0.2, 0.2], [0.2, 0.8], [0.7, 0.15], [0.7, 0.85]]) {
        if (await selected(i)) break;
        await pressIcon(i, ...at);
      }
    }
    await page.until(`${nameOf(nodes[i])} を選べない`, (s, i) => document.querySelectorAll(s)[i].getAttribute('aria-pressed') === 'true' && Boolean(document.querySelector('.inspector .acts')), ICONS, i);
  };
  /** 置き先の枠の中の、今の画面での位置 */
  const goal = (n) => {
    const around = (m) => shared.frameAround({ nodes: all }, m);
    const f = around(n);
    const mates = nodes.filter((m) => around(m) === f);
    const rank = frames.filter((x) => x.serviceId === f.serviceId).sort((a, b) => a.x - b.x).indexOf(f);
    return page.run((kind, rank, slot, total) => {
      const boxes = (kind) => [...document.querySelectorAll(`svg.canvas.editable .${kind}[data-item] > .frame-box`)].map((e) => e.getBoundingClientRect()).sort((a, b) => a.x - b.x);
      const f = boxes(kind)[rank];
      const right = Math.min(f.right, ...(kind === 'vpc' ? [...boxes('public-subnet'), ...boxes('private-subnet')].map((b) => b.x) : []));
      const bar = f.height * 0.1;
      return { x: (f.x + right) / 2, y: f.y + bar + ((f.height - bar) * (slot + 0.5)) / total };
    }, f.serviceId, rank, mates.indexOf(n), mates.length);
  };

  await step('お題を開く', async () => {
    await page.goto(new URL(`p/${problem.id}`, url).href);
    await page.until('お題の画面が開かない', (t) => document.querySelector('.practice h1')?.textContent === t, problem.title);
    return problem.title;
  });
  await step('枠とアイコンを置き、オプションを選ぶ', async () => {
    for (const [selector, list] of [[FRAMES, frames], [ICONS, nodes]])
      for (const [i, n] of list.entries()) {
        const s = shared.findService(n.serviceId);
        await push(`サービス「${s.short}」`, '.palette-item', s.name);
        await counted(`「${s.short}」を押しても増えない`, selector, i + 1);
        for (const o of s.options.filter((o) => n.options[o.id])) {
          if (way === 'press') await page.tap(`オプション「${o.label}」`, '.inspector label.option', o.label);
          else {
            await tabTo(`オプション「${o.label}」`, '.inspector .option input', s.options.indexOf(o));
            await page.key(' ');
          }
          await page.until(`オプション「${o.label}」にチェックが付かない`, (t) => [...document.querySelectorAll('.inspector label.option')].some((e) => e.textContent.trim() === t && e.querySelector('input').checked), o.label);
        }
      }
    return `${nodes.length}個と、枠${frames.length}個`;
  });
  await step('アイコンを、枠の中へ動かす', async () => {
    const inside = nodes.filter((n) => shared.frameAround({ nodes: all }, n));
    for (const n of inside) {
      const i = nodes.indexOf(n);
      await choose(i);
      await push('「動かす」', '.inspector .acts button', '動かす');
      await page.until('案内が出ない', () => Boolean(document.querySelector('.acting')));
      if (way === 'press') await page.press(await goal(n));
      else {
        for (let k = 0; k < 150; k++) {
          const [at, to, dot] = [await spot(i), await goal(n), await page.run(() => parseFloat(document.querySelector('.canvas-wrap').style.backgroundSize))];
          const [dx, dy] = [to.x - at.x, to.y - at.y];
          if (Math.max(Math.abs(dx), Math.abs(dy)) <= dot / 2 + 1) break;
          await page.key(Math.abs(dx) > dot / 2 + 1 ? (dx > 0 ? 'ArrowRight' : 'ArrowLeft') : dy > 0 ? 'ArrowDown' : 'ArrowUp');
        }
        await page.key('Enter');
      }
      await page.until('動かし終わらない', () => !document.querySelector('.acting'));
      const [at, to] = [await spot(i), await goal(n)];
      if (Math.hypot(at.x - to.x, at.y - to.y) > 20) throw new Fail(`${nameOf(n)} が、決めた所に動いていない`);
    }
    return `${inside.length}個`;
  });
  await step('矢印を引く', async () => {
    for (const [k, e] of edges.entries()) {
      const [from, to] = [e.from, e.to].map((id) => nodes.findIndex((n) => n.id === id));
      await choose(from);
      await push('「矢印を引く」', '.inspector .acts button', '矢印を引く');
      await page.until('案内が出ない', () => Boolean(document.querySelector('.acting')));
      if (way === 'press') await pressIcon(to);
      else {
        await tabTo(nameOf(nodes[to]), ICONS, to);
        await page.key('Enter');
      }
      await counted(`${nameOf(nodes[from])} → ${nameOf(nodes[to])} の矢印が増えない`, EDGES, k + 1);
    }
    return `${edges.length}本`;
  });
  if (way === 'press') await step('同じ矢印は引けないと知らせ、「やめる」でやめられる', async () => {
    const [from, to] = [edges[0].from, edges[0].to].map((id) => nodes.findIndex((n) => n.id === id));
    await choose(from);
    await push('「矢印を引く」', '.inspector .acts button', '矢印を引く');
    await pressIcon(to);
    await page.until('もうあると知らせない', () => document.querySelector('.acting p')?.textContent.includes('もうあります'));
    await page.tap('「やめる」', '.acting button');
    await page.until('やめられない', () => !document.querySelector('.acting'));
    await counted('矢印の数が変わった', EDGES, edges.length);
  });
  else await step('矢印を Delete で消しても図の中にとどまり、Ctrl+Z で戻る', async () => {
    await tabTo('矢印', EDGES, edges.length - 1);
    await page.key('Delete');
    await counted('矢印が消えない', EDGES, edges.length - 1);
    await page.until('フォーカスが図から外れた', () => Boolean(document.activeElement.closest('.canvas-wrap')));
    await page.undoKey();
    await counted('矢印が戻らない', EDGES, edges.length);
  });
  if (way === 'key') await step('枠を矢印キーで動かすと、途中で重なったアイコンは付いてこない', async () => {
    const places = () => page.run((s) => [...document.querySelectorAll(s)].map((e) => e.querySelector('.node-box')).map((e) => `${e.getAttribute('x')},${e.getAttribute('y')}`), ICONS);
    const outer = nodes.map((n, i) => i).filter((i) => !shared.frameAround({ nodes: all }, nodes[i]));
    const before = await places();
    // いちばん外の枠が、描く順の最初にある
    await tabTo('枠', FRAMES);
    for (let i = 0; i < 20; i++) await page.key('ArrowLeft');
    const after = await places();
    if (outer.some((i) => after[i] !== before[i])) throw new Fail('枠の外のアイコンまで動いた');
    if (after.every((p, i) => p === before[i])) throw new Fail('枠の中のものが動かない');
    await page.undoKey();
    await page.until('1回の Ctrl+Z で、動かす前に戻らない', (s, before) => [...document.querySelectorAll(s)].map((e) => e.querySelector('.node-box')).every((e, i) => `${e.getAttribute('x')},${e.getAttribute('y')}` === before[i]), ICONS, before);
  });
  await step('採点すると、満点になる', async () => {
    await push('「採点する」', '.actions button', '採点する');
    const score = await page.until('採点の結果が出ない', () => document.querySelector('.result:not(.stale) .score-value b')?.textContent);
    if (score !== '100') throw new Fail(`${score}点`);
    return `${score}点`;
  });
  await step('画面の裏でエラーが出ていない', () => {
    if (page.errors.length > 0) throw new Fail([...new Set(page.errors)].slice(0, 3).join(' ／ '));
  });
}
