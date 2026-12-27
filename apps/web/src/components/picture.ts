import { findService, framesOf, isFrame, type Diagram, type DiagramNode, type GivenNode } from '@dojo/shared';
import { ICON_CREDIT, serviceIcon } from '../serviceIcons';
import { boundaryPoint, center, frameLayout, nodeLayout } from './geometry';

// 描いた図を PNG にして保存する。画面の SVG を写すのではなく、同じ計算（geometry.ts）で canvas に描く。
// SVG を画像にする方法は、中のアイコンが Safari で抜けることがあり、CSP（img-src）も広げることになるため

const PAD = 24;
const GAP = 16;
/** 図が小さくても、題名と出典が読める幅 */
const MIN_WIDTH = 640;
const TITLE = { size: 20, line: 30 };
const CREDIT = { size: 12, line: 20 };
/** 矢印の先の大きさ。Editor.tsx の marker（8 × 線の太さ1.6）と同じ */
const ARROW = 1.28;

const APP_NAME = '構成図ドリル for AWS';
/** アイコンの利用条件（CC BY-ND 2.0）で必要な出典。画像だけが人の手に渡るので、画像の中にも書く。消さないこと */
const CREDITS = [
  APP_NAME,
  `アイコン: ${ICON_CREDIT.title} © ${ICON_CREDIT.owner}（改変なし）`,
  `アイコンのライセンス: ${ICON_CREDIT.license} ${ICON_CREDIT.licenseUrl}`,
  'AWS による提供・承認・後援を受けたものではありません。',
];

/** 画面の色と文字（styles.css）。画像でも同じものを使う */
export interface Look {
  ink: string;
  muted: string;
  line: string;
  bg: string;
  /** 前提のアイコンの地の色 */
  quiet: string;
  font: string;
  /** 枠の種類（サービスID）ごとの色 */
  frame: (serviceId: string) => string;
}

/** 幅に収まるように文を分ける。英単語の途中と、句読点・閉じかっこの前では分けない */
export function wrap(text: string, width: number, measure: (t: string) => number): string[] {
  const words = text.match(/[\x21-\x7e]+[、。）」]*\s?|[^][、。）」]*/gu) ?? [];
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    // 1行に入らない長い英数字は、文字ごとに分ける
    for (const part of measure(word.trimEnd()) > width ? [...word] : [word]) {
      if (line && measure((line + part).trimEnd()) > width) {
        lines.push(line.trimEnd());
        line = part.trimStart();
      } else line += part;
    }
  }
  return line.trim() ? [...lines, line.trimEnd()] : lines;
}

/** 画像にするアイコン。知らないサービスは、画面と同じく描かない */
const drawable = (diagram: Diagram) => diagram.nodes.filter((n) => findService(n.serviceId));
export const canSave = (diagram: Diagram) => drawable(diagram).length > 0;

type Ctx = CanvasRenderingContext2D;

/** 画像の中の配置。大きさは図の座標と同じ単位で、図のまわりの空白は切り詰める */
export function layoutPicture(ctx: Ctx, diagram: Diagram, title: string, font: string, given: GivenNode[] = []) {
  const nodes = drawable(diagram);
  const all = [...given, ...nodes];
  const left = Math.min(...all.map((n) => n.x));
  const top = Math.min(...all.map((n) => n.y));
  const inner = Math.max(...all.map((n) => n.x + n.w)) - left;
  const tall = Math.max(...all.map((n) => n.y + n.h)) - top;
  const width = Math.max(MIN_WIDTH, inner + PAD * 2);
  const lines = (text: string, style: string) => {
    ctx.font = `${style} ${font}`;
    return wrap(text, width - PAD * 2, (t) => ctx.measureText(t).width);
  };
  const titleLines = lines(title, `600 ${TITLE.size}px`);
  const creditLines = CREDITS.flatMap((t) => lines(t, `400 ${CREDIT.size}px`));
  const diagramY = PAD + titleLines.length * TITLE.line + GAP;
  const ruleY = diagramY + tall + PAD;
  return {
    nodes,
    given,
    width,
    height: ruleY + GAP + creditLines.length * CREDIT.line + GAP,
    titleLines,
    creditLines,
    ruleY,
    // 図が幅より小さいときは、真ん中に置く
    shift: { x: (width - inner) / 2 - left, y: diagramY - top },
  };
}

/** 図の座標から画像の画素への倍率。スマホの canvas の上限（約1,677万画素）を超えない範囲で、2倍の細かさにする */
export const pictureScale = (w: number, h: number) => Math.min(2, Math.sqrt(16_000_000 / (w * h)), 8192 / Math.max(w, h));

export function drawPicture(ctx: Ctx, diagram: Diagram, layout: ReturnType<typeof layoutPicture>, icons: Map<string, CanvasImageSource>, look: Look) {
  const { nodes, given, width, height, titleLines, creditLines, ruleY, shift } = layout;
  const text = (t: string, x: number, y: number, style: string, color: string, maxWidth?: number) => {
    ctx.font = `${style} ${look.font}`;
    ctx.fillStyle = color;
    ctx.fillText(t, x, y, maxWidth);
  };
  ctx.fillStyle = look.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  titleLines.forEach((t, i) => text(t, PAD, PAD + TITLE.line * (i + 0.5), `600 ${TITLE.size}px`, look.ink));
  creditLines.forEach((t, i) => text(t, PAD, ruleY + GAP + CREDIT.line * (i + 0.5), `400 ${CREDIT.size}px`, look.muted));

  ctx.save();
  ctx.translate(shift.x, shift.y);
  const drawFrame = (n: DiagramNode, name: string) => {
    const color = look.frame(n.serviceId);
    if (n.serviceId.endsWith('subnet')) {
      ctx.globalAlpha = 0.07;
      ctx.fillStyle = color;
      ctx.fillRect(n.x, n.y, n.w, n.h);
      ctx.globalAlpha = 1;
    }
    ctx.setLineDash(n.serviceId === 'region' ? [5, 4] : []);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(n.x, n.y, n.w, n.h);
    ctx.setLineDash([]);
    const { icon, label } = frameLayout(n);
    const image = icons.get(n.serviceId);
    if (image) ctx.drawImage(image, icon.x, icon.y, icon.size, icon.size);
    text(name, label.x, label.y, '600 12px', look.ink, n.x + n.w - label.x - 6);
  };
  // 画面と同じ順に重ねる: 前提の枠、前提のアイコン、描いた枠、描いたアイコン
  for (const n of framesOf(given)) drawFrame(n, n.label ?? findService(n.serviceId)!.short);
  ctx.textAlign = 'center';
  for (const n of given.filter((g) => !isFrame(g))) {
    const { icon, labelY } = nodeLayout(n, false);
    ctx.beginPath();
    ctx.roundRect(n.x, n.y, n.w, n.h, 4);
    ctx.fillStyle = look.quiet;
    ctx.fill();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = look.line;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    const image = icons.get(n.serviceId);
    if (image) ctx.drawImage(image, icon.x, icon.y, icon.size, icon.size);
    text(n.label ?? findService(n.serviceId)!.short, n.x + n.w / 2, labelY, '600 12px', look.ink);
  }
  ctx.textAlign = 'left';
  for (const n of framesOf(nodes)) drawFrame(n, findService(n.serviceId)!.short);
  ctx.textAlign = 'center';
  for (const n of nodes.filter((n) => !isFrame(n))) {
    const s = findService(n.serviceId)!;
    const options = s.options.filter((o) => n.options[o.id]).map((o) => o.label).join('・');
    const { icon, labelY, optionsY } = nodeLayout(n, options !== '');
    ctx.beginPath();
    ctx.roundRect(n.x, n.y, n.w, n.h, 4);
    ctx.fillStyle = look.bg;
    ctx.fill();
    ctx.strokeStyle = look.line;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    const image = icons.get(s.id);
    if (image) ctx.drawImage(image, icon.x, icon.y, icon.size, icon.size);
    text(s.short, n.x + n.w / 2, labelY, '600 12px', look.ink);
    // 長いときだけ、枠に収まる幅に詰まる
    if (options) text(options, n.x + n.w / 2, optionsY, '400 10px', look.muted, n.w - 12);
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  ctx.strokeStyle = ctx.fillStyle = look.ink;
  ctx.lineWidth = 1.6;
  for (const edge of diagram.edges) {
    const [a, b] = [byId.get(edge.from), byId.get(edge.to)];
    if (!a || !b) continue;
    const [p1, p2] = [boundaryPoint(a, center(b)), boundaryPoint(b, center(a))];
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.save();
    ctx.translate(p2.x, p2.y);
    ctx.rotate(Math.atan2(p2.y - p1.y, p2.x - p1.x));
    ctx.scale(ARROW, ARROW);
    ctx.beginPath();
    ctx.moveTo(-9, -5);
    ctx.lineTo(1, 0);
    ctx.lineTo(-9, 5);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  ctx.beginPath();
  ctx.moveTo(PAD, ruleY);
  ctx.lineTo(width - PAD, ruleY);
  ctx.strokeStyle = look.line;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function lookOf(): Look {
  const root = getComputedStyle(document.documentElement);
  const color = (name: string) => root.getPropertyValue(name).trim();
  return { ink: color('--ink'), muted: color('--muted'), line: color('--line-strong'), bg: color('--bg'), quiet: color('--quiet'), frame: (id) => color(`--frame-${id}`), font: getComputedStyle(document.body).fontFamily };
}

/** アイコンが1つでも読めなければ失敗にする（アイコンの抜けた画像を渡さない） */
async function loadIcons(diagram: Diagram, given: GivenNode[]) {
  const ids = [...new Set([...given, ...drawable(diagram)].map((n) => n.serviceId))];
  return new Map(
    await Promise.all(
      ids.map(async (id) => {
        const url = serviceIcon(id);
        const image = new Image();
        await new Promise<unknown>((resolve, reject) => {
          const fail = () => reject(new Error(`アイコンを読めませんでした: ${id}`));
          // 空の src は、成功も失敗も知らせてこないことがある
          if (!url) return fail();
          image.onload = resolve;
          image.onerror = fail;
          image.src = url;
        });
        return [id, image] as const;
      }),
    ),
  );
}

async function toFile(diagram: Diagram, title: string, given?: GivenNode[]): Promise<File> {
  const look = lookOf();
  const icons = await loadIcons(diagram, given ?? []);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas が使えません');
  const layout = layoutPicture(ctx, diagram, title, look.font, given);
  const scale = pictureScale(layout.width, layout.height);
  canvas.width = Math.round(layout.width * scale);
  canvas.height = Math.round(layout.height * scale);
  ctx.scale(scale, scale);
  drawPicture(ctx, diagram, layout, icons, look);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('画像を作れませんでした');
  return new File([blob], fileName(title), { type: 'image/png' });
}

/** ファイル名に使えない文字を除いた名前。お題の題名は利用者も付けられる */
export const fileName = (title: string) =>
  `${[...title.replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ').trim().replace(/^\.+/, '')].slice(0, 60).join('').trim() || '構成図'}.png`;

/** iPhone・iPad か。iPad は Mac と名乗るので、指で操作できるかも見る */
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);

export async function savePicture(diagram: Diagram, title: string, given?: GivenNode[]): Promise<void> {
  const file = await toFile(diagram, title, given);
  // iPhone のダウンロードは「写真」に入らないので、「画像を保存」を選べる共有の画面を開く。
  // 題名や文も渡すと「画像を保存」が出なくなることがあるので、画像だけを渡す
  if (isIos() && navigator.canShare?.({ files: [file] })) {
    try {
      return await navigator.share({ files: [file] });
    } catch (e) {
      // 共有の画面を閉じただけ
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  // すぐに消すと、保存が始まる前に無くなるブラウザがある
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
