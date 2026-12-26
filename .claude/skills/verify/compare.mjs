// 変更の前と後の写真（verify.mjs --pictures。後のほうは --against で前と比べたもの）から、見た目が変わった画面だけを1枚のページに並べる。
// 使い方: node compare.mjs <前.json> <後.json> <できるページ.html>
// GitHub の成果物としてそのまま開くので、写真はページの中に入れ、スクリプトは使わない。
import { appendFile, readFile, writeFile } from 'node:fs/promises';

const [beforeFile, afterFile, out] = process.argv.slice(2);
if (!out) throw new Error('使い方: node compare.mjs <前.json> <後.json> <できるページ.html>');
const load = async (file) => new Map(JSON.parse(await readFile(file, 'utf8')).map((p) => [p.name, p]));
const [before, after] = await Promise.all([load(beforeFile), load(afterFile)]);

const names = [...new Set([...after.keys(), ...before.keys()])];
const same = names.filter((n) => after.get(n)?.diff?.count === 0);
// 前も後も撮れない画面は、変わったかどうかが分からない
const unknown = names.filter((n) => !before.get(n)?.image && !after.get(n)?.image);
const changed = names.filter((n) => !same.includes(n) && !unknown.includes(n));

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** 違う所を囲む。ほぼ全体が違うときは、囲んでも役に立たないので出さない */
const frame = ([left, top, right, bottom]) =>
  (right - left) * (bottom - top) > 0.5 ? '' : `<span class="frame" style="left:${left * 100}%;top:${top * 100}%;width:${(right - left) * 100}%;height:${(bottom - top) * 100}%"></span>`;
const side = (cls, label, p) =>
  `<figure class="${cls}"><figcaption>${label}</figcaption>${p?.image ? `<div class="photo"><img alt="${label}: ${esc(p.name)}" src="data:image/webp;base64,${p.image}">${p.diff?.box ? frame(p.diff.box) : ''}</div>` : `<p class="none">${p ? `撮れませんでした（${esc(p.error)}）` : 'この画面はありません'}</p>`}</figure>`;
const list = (title, items) => (items.length ? `<h2>${title}</h2><ul>${items.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '');

const html = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>変更の前と後</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 0 12px 48px; font: 16px/1.6 system-ui, sans-serif; }
  h1 { font-size: 20px; margin: 16px 0 4px; }
  h2 { font-size: 16px; margin: 32px 0 8px; }
  .bar { position: sticky; top: 0; z-index: 1; display: flex; gap: 8px; margin: 0 -12px; padding: 8px 12px; background: Canvas; border-bottom: 1px solid GrayText; }
  .bar label { flex: 1; padding: 10px 0; text-align: center; border: 1px solid GrayText; border-radius: 6px; cursor: pointer; }
  .bar input { position: absolute; opacity: 0; }
  .bar label:has(:checked) { background: CanvasText; color: Canvas; }
  .bar label:has(:focus-visible) { outline: 3px solid Highlight; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-items: start; }
  figure { margin: 0; min-width: 0; }
  figcaption { font-size: 14px; }
  img { display: block; width: 100%; border: 1px solid GrayText; }
  .photo { position: relative; }
  .phone .photo { max-width: 390px; }
  .frame { position: absolute; outline: 3px solid #d6336c; outline-offset: 3px; }
  .none { margin: 0; padding: 24px 8px; border: 1px dashed GrayText; }
  @media (max-width: 860px) { .wide { grid-template-columns: 1fr; } }
  body:has(#only-before:checked) .after, body:has(#only-after:checked) .before { display: none; }
  body:has(#only-before:checked) .pair, body:has(#only-after:checked) .pair { grid-template-columns: 1fr; }
</style>
<h1>変更の前と後</h1>
<p>${changed.length ? `${names.length}枚のうち、見た目が変わった${changed.length}枚。「前」と「後」を切り替えると、同じ場所で見比べられます。違いが一部だけのときは、「後」の写真に枠を付けています。` : `${names.length}枚を比べて、見た目が変わった画面はありませんでした。`}</p>
${changed.length ? `<div class="bar">
  <label><input type="radio" name="show" id="both" checked>並べる</label>
  <label><input type="radio" name="show" id="only-before">前</label>
  <label><input type="radio" name="show" id="only-after">後</label>
</div>` : ''}
${changed.map((n) => `<section><h2>${esc(n)}</h2><div class="pair ${(after.get(n) ?? before.get(n)).wide ? 'wide' : 'phone'}">${side('before', '前', before.get(n))}${side('after', '後', after.get(n))}</div></section>`).join('\n')}
${list('撮れなかった画面', unknown)}
${list('変わっていない画面', same)}
</html>
`;
await writeFile(out, html);

console.log(`比べた ${names.length}枚、変わった ${changed.length}枚、撮れなかった ${unknown.length}枚（${Math.round(html.length / 1024)}KB）`);
for (const n of changed) console.log(`  変わった ${n}${after.get(n)?.diff ? `（違う点 ${after.get(n).diff.count}、場所は左から${after.get(n).diff.box.map((v) => `${Math.round(v * 100)}%`).join('・')}）` : ''}`);
for (const n of same.filter((n) => after.get(n).diff.most > 0)) console.log(`  見て分からない差 ${n}（色の差は最大 ${after.get(n).diff.most}/255）`);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `changed=${changed.length}\ntotal=${names.length}\nunknown=${unknown.length}\n`);
