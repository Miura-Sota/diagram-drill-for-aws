import { frameAround, normalizeDiagram, REASON_MAX, type Diagram } from '@dojo/shared';

/** 描いている途中の図 */
const draftKey = (problemId: string) => `dojo:draft:${problemId}`;
/** 最後に採点した図 */
const gradedKey = (problemId: string) => `dojo:graded:${problemId}`;
/** ログインせずに採点した最高点 */
const bestKey = (problemId: string) => `dojo:best:${problemId}`;
/** 「なぜ？」の練習で書いた答え */
const reasonKey = (problemId: string, questionId: string) => `dojo:reason:${problemId}:${questionId}`;

/** 形が壊れた・古い形式のものは parse で null にして捨てる */
export function read<T>(key: string, parse: (v: unknown) => T | null): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? parse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** 容量切れなどで保存できなくても、採点や提出は止めない。保存できたかを返す */
export function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** 位置と大きさを除いた中身。どの枠（VPCなど）の中にあるかは、採点に関わるので含める。外したオプションは、付けていないのと同じに扱う */
const content = (d: Diagram) =>
  JSON.stringify([d.nodes.map((n) => [n.id, n.serviceId, frameAround(d, n)?.id, Object.keys(n.options ?? {}).filter((o) => n.options[o]).sort()]), d.edges.map((e) => [e.from, e.to])]);

/** 採点に関わる中身が同じか。採点後にアイコンを動かしただけなら「同じ図」とみなす */
export const sameContent = (a: Diagram, b: Diagram) => content(a) === content(b);

/**
 * お題を開いたときの図。採点が済んだままの図なら白紙から始め、previous で前回の図を呼び出せるようにする。
 * 採点前や、採点後に描き直している途中の図は、そのまま続きから開く
 */
export function openDraft(problemId: string): { diagram: Diagram; previous: Diagram | null } {
  const draft = read(draftKey(problemId), normalizeDiagram) ?? { nodes: [], edges: [] };
  const previous = read(gradedKey(problemId), normalizeDiagram);
  const graded = previous !== null && sameContent(draft, previous);
  return { diagram: graded ? { nodes: [], edges: [] } : draft, previous };
}

export function saveDraft(problemId: string, d: Diagram) {
  write(draftKey(problemId), d);
}

/** 採点した図を覚える。白紙の採点では、前回の図を消さない */
export function saveGraded(problemId: string, d: Diagram) {
  if (d.nodes.length > 0) write(gradedKey(problemId), d);
}

const parseScore = (v: unknown) => (typeof v === 'number' && v >= 0 && v <= 100 ? v : null);

const readBest = (problemId: string) => read(bestKey(problemId), parseScore);

/** このブラウザに残した、お題ごとの最高点 */
export function readBests(problemIds: string[]): Map<string, number> {
  const best = new Map<string, number>();
  for (const id of problemIds) {
    const score = readBest(id);
    if (score !== null) best.set(id, score);
  }
  return best;
}

/** 前より高いときだけ残す */
export function saveBest(problemId: string, score: number) {
  if (score > (readBest(problemId) ?? -1)) write(bestKey(problemId), score);
}

/** このブラウザで、お題を解き始めたことがあるか。開いただけ（図が白紙）なら false */
export function hasStarted(): boolean {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').some(
      (k) => k.startsWith(bestKey('')) || ([draftKey(''), gradedKey('')].some((p) => k.startsWith(p)) && Boolean(read(k, normalizeDiagram)?.nodes.length)),
    );
  } catch {
    return false;
  }
}

/** お題ごと消すときに、描いた図も消す */
export function removeDiagrams(problemId: string) {
  try {
    localStorage.removeItem(draftKey(problemId));
    localStorage.removeItem(gradedKey(problemId));
  } catch {
    /* 残っても、どの画面からも開かれない */
  }
}

/** このブラウザに保存したもの（図、点数、答え、自分のお題）をすべて消す。退会したときに使う */
export function clearBrowserData() {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) if (key?.startsWith('dojo:')) localStorage.removeItem(key);
  } catch {
    /* 保存が止められているブラウザ。残っているものも無い */
  }
}

/** 退会した直後の目印。読み込み直したあとに「退会しました」を1回だけ出すため、このタブの中だけに置く */
const JUST_LEFT = 'dojo:just-left';
export function markJustLeft() {
  try {
    sessionStorage.setItem(JUST_LEFT, '1');
  } catch {
    /* 知らせが「ログインしていません」になるだけ */
  }
}
export function justLeft(): boolean {
  try {
    return sessionStorage.getItem(JUST_LEFT) !== null;
  } catch {
    return false;
  }
}
export function clearJustLeft() {
  try {
    sessionStorage.removeItem(JUST_LEFT);
  } catch {
    /* 目印も残っていない */
  }
}

/**
 * 前にログインしたままか。ログインの確認が終わるまでの間に、あとから出るものの場所を空けておくためだけに使う。
 * 新しく何かを保存せず、ログインの部品（Amplify）が残す名前があるかだけを見る
 */
export function mayBeSignedIn(): boolean {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).some((k) => k?.startsWith('CognitoIdentityServiceProvider.') && k.endsWith('.LastAuthUser'));
  } catch {
    return false;
  }
}

/** 「なぜ？」の答え。compared は、最後に回答例と見比べた答え */
export interface ReasonAnswer {
  text: string;
  compared: string;
}

function parseReason(v: unknown): ReasonAnswer | null {
  if (typeof v !== 'object' || v === null) return null;
  const { text, compared } = v as Record<string, unknown>;
  if (typeof text !== 'string' || typeof compared !== 'string') return null;
  return { text: text.slice(0, REASON_MAX), compared: compared.slice(0, REASON_MAX) };
}

/**
 * お題を開いたときの答え。図と同じで、見比べ終わった答えなら白紙から始め（compared で呼び出せる）、書いている途中なら続きから開く
 */
export function openReason(problemId: string, questionId: string): ReasonAnswer {
  const saved = read(reasonKey(problemId, questionId), parseReason) ?? { text: '', compared: '' };
  return saved.text === saved.compared ? { ...saved, text: '' } : saved;
}

export function saveReason(problemId: string, questionId: string, answer: ReasonAnswer) {
  write(reasonKey(problemId, questionId), answer);
}
