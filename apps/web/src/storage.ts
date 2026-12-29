import { frameAround, normalizeDiagram, REASON_MAX, type Diagram } from '@dojo/shared';

/** だれの図と答えか。ログイン中の人のものは名前を分け、ほかの人に出さない。owner は利用者の番号（ログインしていなければ null） */
const OWNED = 'dojo:@';
const place = (owner: string | null) => (owner ? `${OWNED}${owner}:` : 'dojo:');
/** 描いている途中の図。ログイン中の人の分は、アカウントのどの版をもとにしたかも一緒に残す（drafts.ts） */
export const draftKey = (problemId: string, owner: string | null = null) => `${place(owner)}draft:${problemId}`;
/** 最後に採点した図 */
export const gradedKey = (problemId: string, owner: string | null = null) => `${place(owner)}graded:${problemId}`;
/** ログインせずに採点した最高点 */
const bestKey = (problemId: string) => `dojo:best:${problemId}`;
/** お題ごとの人数に、もう数えた印（counts.ts）。だれの印かは残さない */
const COUNTED = 'dojo:counted:';
export const countedKey = (problemId: string) => `${COUNTED}${problemId}`;
/** 「なぜ？」の練習で書いた答え。アカウントには保存しないので、ログアウトしても消さず、本人にだけ出す */
const reasonsOf = (owner: string | null) => `${place(owner)}reason:`;
const reasonKey = (problemId: string, questionId: string, owner: string | null) => `${reasonsOf(owner)}${problemId}:${questionId}`;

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

/** prefix で始まる名前の、続きの部分 */
export function storedKeys(prefix: string): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  } catch {
    return [];
  }
}

export function removeKeys(keys: string[]) {
  try {
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    /* 保存が止められているブラウザ。残っているものも無い */
  }
}

/** 最後にログインしていた人の番号。ログインを確かめている間に、だれの図を出すかを決めるために使う */
const LAST_USER = 'dojo:last-user';
export const lastUser = () => read(LAST_USER, (v) => (typeof v === 'string' && v ? v : null));
export function rememberUser(id: string | null) {
  if (id) write(LAST_USER, id);
  else removeKeys([LAST_USER]);
}

/** 位置と大きさを除いた中身。どの枠（VPCなど）の中にあるかは、採点に関わるので含める。外したオプションは、付けていないのと同じに扱う */
const content = (d: Diagram) =>
  JSON.stringify([d.nodes.map((n) => [n.id, n.serviceId, frameAround(d, n)?.id, Object.keys(n.options ?? {}).filter((o) => n.options[o]).sort()]), d.edges.map((e) => [e.from, e.to])]);

/** 採点に関わる中身が同じか。採点後にアイコンを動かしただけなら「同じ図」とみなす */
export const sameContent = (a: Diagram, b: Diagram) => content(a) === content(b);

export const readDraft = (problemId: string, owner: string | null = null) =>
  read(draftKey(problemId, owner), (v) => normalizeDiagram(owner ? (v as { diagram?: unknown } | null)?.diagram : v));
export const readGraded = (problemId: string, owner: string | null = null) => read(gradedKey(problemId, owner), normalizeDiagram);

/**
 * お題を開いたときの図。採点が済んだままの図なら白紙から始め、previous で前回の図を呼び出せるようにする。
 * 採点前や、採点後に描き直している途中の図は、そのまま続きから開く
 */
export function openDraft(problemId: string, owner: string | null = null): { diagram: Diagram; previous: Diagram | null } {
  const draft = readDraft(problemId, owner) ?? { nodes: [], edges: [] };
  const previous = readGraded(problemId, owner);
  const graded = previous !== null && sameContent(draft, previous);
  return { diagram: graded ? { nodes: [], edges: [] } : draft, previous };
}

export function saveDraft(problemId: string, d: Diagram) {
  write(draftKey(problemId), d);
}

/** 採点した図を覚える。白紙の採点では、前回の図を消さない */
export function saveGraded(problemId: string, d: Diagram, owner: string | null = null): boolean {
  return d.nodes.length > 0 && write(gradedKey(problemId, owner), d);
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
export function hasStarted(owner: string | null = null): boolean {
  const drew = (who: string | null) =>
    storedKeys(draftKey('', who)).some((id) => readDraft(id, who)?.nodes.length) || storedKeys(gradedKey('', who)).some((id) => readGraded(id, who)?.nodes.length);
  return storedKeys(bestKey('')).length > 0 || drew(null) || (owner !== null && drew(owner));
}

/** お題ごと消すときに、描いた図も消す */
export function removeDiagrams(problemId: string, owner: string | null = null) {
  removeKeys([draftKey(problemId, owner), gradedKey(problemId, owner)]);
}

/** このブラウザに保存したもの（図、点数、答え、自分のお題）をすべて消す。退会したときに使う。ほかの人の、まだ保存できていない図と答え、人数を二重に数えないための印は残す */
export function clearBrowserData(owner: string | null = null) {
  const keys = storedKeys('').filter((k) => k.startsWith('dojo:') && !k.startsWith(COUNTED));
  removeKeys(keys.filter((k) => !k.startsWith(OWNED) || (owner !== null && k.startsWith(place(owner)))));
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
export function openReason(problemId: string, questionId: string, owner: string | null = null): ReasonAnswer {
  const saved = read(reasonKey(problemId, questionId, owner), parseReason) ?? { text: '', compared: '' };
  return saved.text === saved.compared ? { ...saved, text: '' } : saved;
}

export function saveReason(problemId: string, questionId: string, answer: ReasonAnswer, owner: string | null = null) {
  write(reasonKey(problemId, questionId, owner), answer);
}

/** いちばん新しい答え。書いている途中のものがあればそれ、無ければ最後に見比べたもの */
const newest = (a: ReasonAnswer) => (a.text.trim() ? a.text : a.compared);

/**
 * だれのものか印の無い答え（ログインする前に書いたもの）を、すべてこの人の答えにする。
 * この人の答えがすでにあって違うときは、ログインする前の答えを書きかけとして出し、この人の答えは「前回の答え」に残す
 */
export function claimReasons(owner: string) {
  for (const id of storedKeys(reasonsOf(null))) {
    const from = reasonsOf(null) + id;
    const to = reasonsOf(owner) + id;
    const before = read(from, parseReason);
    const mine = read(to, parseReason);
    const text = before ? newest(before) : '';
    const old = mine ? newest(mine) : '';
    // 移せなければ、もとの答えを残しておく
    if (!text || text === old || write(to, old ? { text, compared: old } : before)) removeKeys([from]);
  }
}
