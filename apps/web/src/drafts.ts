import { ACCOUNT_LEAVING, DRAFT_CONFLICT, DRAFT_MAX_BYTES, DRAFT_PAST_MAX, draftBytes, isDraftRev, NO_PROBLEM, normalizeDiagram, type Diagram, type Draft, type DraftVersion } from '@dojo/shared';
import { ApiError, type Api } from './api';
import { loadCustomProblems } from './customProblems';
import { draftKey, gradedKey, lastUser, read, readDraft, readGraded, removeDiagrams, removeKeys, sameContent, saveDraft, saveGraded, storedKeys, write } from './storage';

/**
 * 描きかけの図を、アカウントと合わせる（画面に触らない部分）。
 * - 描いた図はまずブラウザに残し、アカウントへはあとから送る。送れなくても作図は止めない
 * - ログイン中の図は、だれの図かの印（owner。Cognito の利用者の番号）を付けた名前で残す。ほかの人には出ない
 */

/** 描いている間に、アカウントへ送る間隔 */
export const SEND_EVERY_MS = 60_000;
/** 続けて送るときの間隔。API は全体で1秒5回までなので、ほかの操作の分を空ける */
const GAP_MS = 300;
/** 返事が届かなかった版を覚えておく数 */
const SENT_MAX = 5;

/** アカウントの、どの版をもとにした図か */
export interface Base {
  /** もとにした版。アカウントに無ければ null */
  rev: string | null;
  /** その版の中身の印（contentMark）。今の図と違えば、描き足している */
  saved: string | null;
  past: string[];
  /** 送ったが、届いたか分からない版と、その中身の印 */
  sent: [rev: string, mark: string][];
}
const NONE: Base = { rev: null, saved: null, past: [], sent: [] };

/** ブラウザに残す、ログイン中の人の図 */
interface Stored {
  diagram: Diagram;
  base: Base;
  /** ほかの端末の図とぶつかっている。お題を開いて選んでもらうまで、自動では送らない */
  held?: true;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
function parseStored(v: unknown): Stored | null {
  const { diagram: raw, base, held } = (v ?? {}) as { diagram?: unknown; base?: Partial<Base>; held?: unknown };
  const diagram = normalizeDiagram(raw);
  if (!diagram) return null;
  const { rev, saved, past, sent } = base ?? {};
  // もとの版が読めなければ「分からない」にする。アカウントの図と違えば、選んでもらうことになる
  const ok = isDraftRev(rev) && isStr(saved);
  return {
    diagram,
    base: {
      rev: ok ? rev : null,
      saved: ok ? saved : null,
      past: Array.isArray(past) ? past.filter(isDraftRev).slice(0, DRAFT_PAST_MAX) : [],
      sent: Array.isArray(sent) ? sent.filter((s) => Array.isArray(s) && isDraftRev(s[0]) && isStr(s[1])).slice(-SENT_MAX) : [],
    },
    ...(held === true ? { held } : {}),
  };
}
const readStored = (id: string, owner: string) => read(draftKey(id, owner), parseStored);

/** 中身が同じかを見分ける短い印（53ビット）。位置も含む */
export function contentMark({ diagram, graded }: Draft): string {
  const s = JSON.stringify([normalizeDiagram(diagram), graded]);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const drawn = (d: Diagram | null | undefined): d is Diagram => Boolean(d?.nodes.length);
const withGraded = (diagram: Diagram, graded: Diagram | null): Draft => ({ diagram, graded: drawn(graded) && sameContent(diagram, graded) });

/** アカウントに無い変更があるか。何も描いていない白紙は、送るものが無い */
const isDirty = (d: Draft, base: Base) => contentMark(d) !== base.saved && (drawn(d.diagram) || base.rev !== null || base.sent.length > 0);

/** 版の番号の前半。画面を開くたびに変わるので、端末や人を見分けることには使えない */
const random = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
const writerOf = (rev: string) => rev.split('-')[0];

/** もとの版の履歴に、もとの版そのものを足す。同じところから出た版は最後の1つでよい */
function nextPast({ rev, past }: Base): string[] {
  const seen = new Set<string>();
  return (rev ? [rev, ...past] : past).filter((r) => !seen.has(writerOf(r)) && seen.add(writerOf(r))).slice(0, DRAFT_PAST_MAX);
}

/** この端末の図とアカウントの図を比べて、どうするかを決める */
export function compare(local: Draft | null, base: Base, remote: DraftVersion | null): { todo: 'nothing' | 'send' | 'take' | 'ask'; base: Base } {
  if (!remote) return { todo: local && drawn(local.diagram) ? 'send' : 'nothing', base: NONE };
  const mark = contentMark(remote);
  const now: Base = { rev: remote.rev, saved: mark, past: remote.past, sent: [] };
  if (!local) return { todo: 'take', base: now };
  const mine = contentMark(local);
  if (mine === mark) return { todo: 'nothing', base: now };
  // アカウントの図は、この端末が最後に合わせた（か、送って返事が届かなかった）版のまま
  if (remote.rev === base.rev || base.sent.some(([rev]) => rev === remote.rev)) return { todo: 'send', base: now };
  // 返事は届かなかったが、ほかの端末がその版の続きを描いていれば、届いていたと分かる
  const landed = base.sent.find(([rev]) => remote.past.includes(rev));
  if (mine === (landed ? landed[1] : base.saved) || !drawn(local.diagram)) return { todo: 'take', base: now };
  return { todo: drawn(remote.diagram) ? 'ask' : 'send', base: now };
}

/** 図をどちらにするか選んでもらうときの、もう一方の図 */
export interface OtherDraft extends Draft {
  /** account: ほかの端末で描いた図。browser: このブラウザで、ログインする前に描いた図 */
  from: 'account' | 'browser';
}
/** アカウントへの保存の様子。large: 大きすぎて送れない。leaving: 退会の途中 */
export type DraftStatus = 'ok' | 'failed' | 'large' | 'leaving';

type DraftApi = Pick<Api, 'draft' | 'saveDraft'>;

/** 送っている途中のもの。一覧に戻ったとき、二重に送らないために待つ */
const sending = new Set<Promise<unknown>>();
/** 開いているお題の図 */
const open = new Set<DraftFile>();
/** 同じお題を最後に扱ったもの。離れた画面の処理が遅れて終わったとき、新しい画面の図に触らないために見る */
const latest = new Map<string, DraftFile>();

/** お題1つの、描きかけの図 */
export class DraftFile {
  other: OtherDraft | null = null;
  status: DraftStatus = 'ok';
  /** 画面に出すものを替える。取り込んだ図 */
  onTake: (d: Draft) => void = () => {};
  /** other か status が変わった */
  onChange: () => void = () => {};

  private diagram: Diagram | null;
  private graded: Diagram | null;
  private base: Base;
  private remote: Base | null = null;
  private api: DraftApi | null = null;
  private writer = random();
  private localTimer: ReturnType<typeof setTimeout> | undefined;
  private sendTimer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: { mark: string; done: Promise<void> } | null = null;
  private checkedAt = -Infinity;
  /** 確かめた回数と、もとの版が動きうることをした回数。待っている間に増えていたら、届いた返事は古い */
  private checks = 0;
  private moves = 0;
  private closed = false;

  constructor(
    readonly id: string,
    private owner: string | null,
  ) {
    this.diagram = readDraft(id, owner);
    this.graded = readGraded(id, owner);
    this.base = (owner && readStored(id, owner)?.base) || NONE;
  }

  private get local(): Draft | null {
    return this.diagram && withGraded(this.diagram, this.graded);
  }
  get dirty() {
    return this.local !== null && isDirty(this.local, this.base);
  }

  private tell(change: Partial<Pick<DraftFile, 'other' | 'status'>>) {
    Object.assign(this, change);
    if (!this.closed) this.onChange();
  }

  /** ブラウザに残す */
  private store() {
    clearTimeout(this.localTimer);
    this.localTimer = undefined;
    if (!this.diagram) return;
    if (!this.owner) return void saveDraft(this.id, this.diagram);
    const held = this.other?.from === 'account' ? { held: true } : {};
    write(draftKey(this.id, this.owner), { diagram: this.diagram, base: this.base, ...held });
  }

  /** 描いた。ドラッグ中は毎フレーム変わるので、止まってから残す */
  set(diagram: Diagram) {
    this.diagram = diagram;
    clearTimeout(this.localTimer);
    this.localTimer = setTimeout(() => this.store(), 300);
    this.later();
  }

  /** 採点した。白紙の採点では、前回の図を消さない */
  grade(diagram: Diagram) {
    if (!drawn(diagram)) return;
    this.graded = diagram;
    saveGraded(this.id, diagram, this.owner);
    this.later();
  }

  /** まだ残していない変更があれば、すぐ残す */
  flush() {
    if (this.localTimer !== undefined) this.store();
  }

  private later() {
    if (this.api && !this.closed) this.sendTimer ??= setTimeout(() => void (this.checkedAt < 0 ? this.check() : this.send()), SEND_EVERY_MS);
  }
  private stopLater() {
    clearTimeout(this.sendTimer);
    this.sendTimer = undefined;
  }

  /** ログインしていると分かった。ログインする前に描いた図があれば、この人の図にしてから、アカウントと合わせる */
  connect(api: DraftApi, owner: string) {
    this.closed = false;
    open.add(this);
    this.api = api;
    latest.set(this.id, this);
    const before = this.owner;
    if (before === null) this.flush();
    this.owner = owner;
    const claimed = claim(this.id, owner);
    if (claimed) {
      if (!claimed.moved) return this.tell({ other: { ...claimed.draft, from: 'browser' } });
      this.diagram = claimed.draft.diagram;
      this.graded = readGraded(this.id, owner) ?? this.graded;
      this.base = readStored(this.id, owner)?.base ?? this.base;
      // 描いている途中でログインしたときは、もう画面に出ている
      if (before !== null) this.onTake(claimed.draft);
    } else if (before === null) {
      this.diagram = readDraft(this.id, owner);
      this.graded = readGraded(this.id, owner);
      this.base = readStored(this.id, owner)?.base ?? NONE;
    }
    void this.check();
  }

  /** 画面に出さずに、残っていた変更だけを送る */
  sendOnce(api: DraftApi) {
    this.api = api;
    this.closed = true;
    latest.set(this.id, this);
    return this.send();
  }

  /** 画面を離れる。残っている変更を送る */
  close() {
    this.flush();
    this.stopLater();
    this.closed = true;
    open.delete(this);
    void this.send();
  }

  /** 開いたままの画面に戻ってきた。ほかの端末で描いているかもしれないので、しばらくたっていれば確かめる */
  recheck() {
    if (this.api && !this.other && Date.now() - this.checkedAt > SEND_EVERY_MS) void this.check();
  }

  /** アカウントの図を確かめて、合わせる */
  async check(tries = 0): Promise<void> {
    const { api, owner } = this;
    if (!api || !owner || this.other) return;
    this.stopLater();
    const check = ++this.checks;
    const { moves } = this;
    let remote: DraftVersion | null;
    try {
      remote = await api.draft(this.id, owner);
    } catch {
      if (check !== this.checks) return;
      this.checkedAt = -Infinity;
      this.tell({ status: 'failed' });
      return this.later();
    }
    // 待っている間に、もう一方を選ぶ画面になっていることがある
    if (this.other || check !== this.checks) return;
    // もう離れた画面。送るものが無いか、開き直した画面が続きを引き受けていれば、何も書かない
    if (this.closed && (!this.dirty || latest.get(this.id) !== this)) return;
    // 待っている間に保存したか、まだ保存の途中。届いた図は古いかもしれないので、終わってから確かめ直す
    if (moves !== this.moves || this.inFlight) {
      await this.inFlight?.done;
      return check === this.checks ? this.check(tries) : undefined;
    }
    this.checkedAt = Date.now();
    const { todo, base } = compare(this.local, this.base, remote);
    if (todo === 'ask') {
      this.remote = base;
      this.tell({ other: { diagram: remote!.diagram, graded: remote!.graded, from: 'account' }, status: 'ok' });
      return this.store();
    }
    this.base = base;
    if (todo === 'take') this.take(remote!);
    else this.store();
    if (todo !== 'send') return this.tell({ status: 'ok' });
    // 確かめるそばから別の端末が保存し続けるときに、いつまでも繰り返さない
    if (tries < 3) return this.send(tries + 1);
    this.later();
  }

  private take(d: Draft) {
    this.diagram = d.diagram;
    if (d.graded) {
      this.graded = d.diagram;
      saveGraded(this.id, d.diagram, this.owner);
    }
    this.store();
    if (!this.closed) this.onTake(d);
  }

  /** アカウントに無い変更があれば送る */
  send(tries = 0): Promise<void> {
    const { api, owner, local } = this;
    if (!api || !owner || this.other) return Promise.resolve();
    this.stopLater();
    if (!local || !isDirty(local, this.base)) {
      if (this.status === 'large') this.tell({ status: 'ok' });
      return Promise.resolve();
    }
    const mark = contentMark(local);
    // 画面を離れるときは、続けて2回呼ばれることがある
    if (this.inFlight?.mark === mark) return this.inFlight.done;
    if (draftBytes(local.diagram) > DRAFT_MAX_BYTES) {
      this.tell({ status: 'large' });
      return Promise.resolve();
    }
    const flight = { mark, done: this.put(api, owner, local, mark, tries) };
    this.inFlight = flight;
    sending.add(flight.done);
    return flight.done.finally(() => {
      sending.delete(flight.done);
      if (this.inFlight === flight) this.inFlight = null;
    });
  }

  private async put(api: DraftApi, owner: string, local: Draft, mark: string, tries: number) {
    this.moves++;
    const base = this.base;
    const rev = `${this.writer}-${random()}`;
    const past = nextPast(base);
    // 返事が届かなくても、あとで自分の版だと分かるように、送る前に書いておく
    this.base = { ...base, sent: [...base.sent, [rev, mark] as [string, string]].slice(-SENT_MAX) };
    this.store();
    try {
      await api.saveDraft(this.id, { ...local, rev, past }, base.rev, owner);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === DRAFT_CONFLICT) {
        // このあとの送り直しが、自分の終わりを待って止まらないように
        this.inFlight = null;
        return this.check(tries);
      }
      // ほかの端末でお題ごと消した。図も消すと断ってあるので、残さない
      if (code === NO_PROBLEM && this.closed && !loadCustomProblems().some((p) => p.id === this.id)) return removeDiagrams(this.id, owner);
      this.tell({ status: code === ACCOUNT_LEAVING ? 'leaving' : e instanceof ApiError && e.status === 413 ? 'large' : 'failed' });
      return this.later();
    }
    this.moves++;
    const landed: Base = { rev, saved: mark, past, sent: [] };
    if (this.base.sent.some(([r]) => r === rev)) this.base = landed;
    settle(this.id, owner, landed);
    this.tell({ status: 'ok' });
    if (this.dirty) this.later();
  }

  /** どちらの図を使うか決めた。選ばなかった図は消える（画面では「元に戻す」で、替える前の図に戻せる） */
  choose(which: 'mine' | 'other') {
    const { other } = this;
    if (!other) return;
    this.other = null;
    this.moves++;
    if (other.from === 'browser') {
      if (which === 'other') this.graded = readGraded(this.id) ?? this.graded;
      if (which === 'other' && this.graded) saveGraded(this.id, this.graded, this.owner);
      removeDiagrams(this.id);
    } else {
      this.base = this.remote!;
    }
    if (which === 'other') {
      this.diagram = other.diagram;
      if (other.graded) this.grade(other.diagram);
    }
    this.store();
    this.tell({});
    void (other.from === 'browser' ? this.check() : this.send());
  }
}

/** 保存できたことを、ブラウザに残した図にも書く。別のタブが書き換えていたら触らない */
function settle(id: string, owner: string, landed: Base) {
  const stored = readStored(id, owner);
  if (!stored?.base.sent.some(([rev]) => rev === landed.rev)) return;
  write(draftKey(id, owner), { ...stored, base: landed });
  // 送っている間にログアウトしていたら、この端末には残さない
  if (lastUser() !== owner) forgetIfSaved(id, owner);
}

/**
 * ログインする前に描いた図を、この人の図にする。
 * この人の図がすでにあって中身も違うときは、動かさずに返す（どちらを使うか選んでもらう）
 */
function claim(id: string, owner: string): { draft: Draft; moved: boolean } | null {
  const diagram = readDraft(id);
  const graded = readGraded(id);
  // 採点したあとに開き直しただけの白紙は、採点が済んだままの図とみなす
  const mine = drawn(diagram) ? diagram : graded;
  if (!drawn(mine)) return null;
  const draft = withGraded(mine, graded);
  const stored = readStored(id, owner);
  if (stored && drawn(stored.diagram)) {
    if (contentMark(withGraded(stored.diagram, readGraded(id, owner))) !== contentMark(draft)) return { draft, moved: false };
    removeDiagrams(id);
    return null;
  }
  // 移せなければ、もとの図を残しておく
  if (write(draftKey(id, owner), { diagram: mine, base: stored?.base ?? NONE }) && (!graded || saveGraded(id, graded, owner))) removeDiagrams(id);
  return { draft, moved: true };
}

/** この人の図がこのブラウザにあるか、あるいはログインする前の図が無いか（確かめる前に、この人の画面として出してよいか） */
export const canOpenAs = (id: string, owner: string) => hasOwn(id, owner) || !(drawn(readDraft(id)) || drawn(readGraded(id)));
/** この人の図が、このブラウザに残っているか */
export const hasOwn = (id: string, owner: string) => drawn(readDraft(id, owner)) || drawn(readGraded(id, owner));

const idsOf = (owner: string) => storedKeys(draftKey('', owner));
const storedDirty = (id: string, owner: string) => {
  const stored = readStored(id, owner);
  return stored && isDirty(withGraded(stored.diagram, readGraded(id, owner)), stored.base) ? stored : null;
};

/** まだアカウントに保存できていない図の数 */
export const countUnsaved = (owner: string) => idsOf(owner).filter((id) => storedDirty(id, owner)).length;

/** 前に送れなかった図を送る。選んでもらう必要があるものは、お題を開くまで残す */
export async function sendLeft(api: DraftApi, owner: string, active: () => boolean = () => true) {
  await Promise.allSettled([...sending]);
  for (const id of idsOf(owner)) {
    if (!active()) return;
    const stored = storedDirty(id, owner);
    if (!stored || stored.held || [...open].some((f) => f.id === id)) continue;
    const file = new DraftFile(id, owner);
    await file.sendOnce(api);
    if (file.status === 'failed' || file.status === 'leaving') return;
    await new Promise((r) => setTimeout(r, GAP_MS));
  }
}

/** ログアウトする前に、描いている図も含めてすべて送る */
export async function sendAll(api: DraftApi, owner: string) {
  await Promise.all([...open].map((f) => (f.flush(), f.send())));
  await sendLeft(api, owner);
}

/** アカウントに保存できている図を、このブラウザから消す */
function forgetIfSaved(id: string, owner: string) {
  const stored = readStored(id, owner);
  if (!stored || storedDirty(id, owner)) return;
  const graded = readGraded(id, owner);
  const same = drawn(graded) && sameContent(stored.diagram, graded);
  removeKeys(same ? [draftKey(id, owner), gradedKey(id, owner)] : [draftKey(id, owner)]);
}

/** ログアウトした。アカウントに保存できた図は残さない（ほかの人と使う端末のため）。まだの図は、本人が次にログインするまで残す */
export function forgetSaved(owner: string) {
  for (const id of idsOf(owner)) forgetIfSaved(id, owner);
}
