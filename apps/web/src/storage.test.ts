import type { Diagram } from '@dojo/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REASON_MAX } from '@dojo/shared';
import { claimReasons, clearBrowserData, hasStarted, mayBeSignedIn, openDraft, openReason, readBests, sameContent, saveBest, saveDraft, saveGraded, saveReason } from './storage';

const node = (id: string, serviceId: string, options: Record<string, boolean> = {}, x = 0) => ({ id, serviceId, x, y: 0, w: 120, h: 64, options });
const drawn: Diagram = { nodes: [node('u', 'user'), node('s', 's3', { versioning: true })], edges: [{ id: 'e', from: 'u', to: 's' }] };
const blank: Diagram = { nodes: [], edges: [] };

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  return () => vi.unstubAllGlobals();
});

describe('clearBrowserData', () => {
  it('このアプリが保存したものだけを、人数を数えた印のほかは残らず消す', () => {
    saveDraft('p', drawn);
    saveGraded('p', drawn);
    saveReason('p', 'q', { text: 'a', compared: '' });
    saveBest('p', 80);
    store.set('dojo:custom-problems', '[]');
    store.set('CognitoIdentityServiceProvider.x', 'token');
    // 退会したあとに解き直しても、人数を二重に数えないため
    store.set('dojo:counted:p', '["opened"]');
    vi.stubGlobal('localStorage', { get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null, removeItem: (k: string) => store.delete(k) });
    clearBrowserData();
    expect([...store.keys()]).toEqual(['CognitoIdentityServiceProvider.x', 'dojo:counted:p']);
  });
  it('ほかの人の、まだアカウントに保存できていない図と、答えは消さない', () => {
    const others = ['dojo:@other:draft:p', 'dojo:@other:reason:p:q'];
    for (const k of ['dojo:draft:p', 'dojo:@me:draft:p', 'dojo:@me:reason:p:q', ...others]) store.set(k, '{}');
    vi.stubGlobal('localStorage', { get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null, removeItem: (k: string) => store.delete(k) });
    clearBrowserData('me');
    expect([...store.keys()]).toEqual(others);
  });
  it('保存が止められているブラウザでも落ちない', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(clearBrowserData).not.toThrow();
  });
});

describe('mayBeSignedIn', () => {
  it('ログインの部品が残した名前があるときだけ true', () => {
    vi.stubGlobal('localStorage', { get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null });
    expect(mayBeSignedIn()).toBe(false);
    store.set('CognitoIdentityServiceProvider.abc.a@example.com.idToken', 'x');
    expect(mayBeSignedIn()).toBe(false);
    store.set('CognitoIdentityServiceProvider.abc.LastAuthUser', 'a@example.com');
    expect(mayBeSignedIn()).toBe(true);
  });
});

describe('最高点', () => {
  it('前より高いときだけ書き換え、採点していないお題は含めない', () => {
    for (const score of [0, 60, 40]) saveBest('p', score);
    saveBest('zero', 0);
    expect([...readBests(['p', 'zero', 'other'])]).toEqual([['p', 60], ['zero', 0]]);
  });
  it('壊れた点数は無視し、次の採点で直る', () => {
    for (const bad of ['{', '"100"', '101', '-1', 'null']) {
      store.set('dojo:best:p', bad);
      expect(readBests(['p']).size).toBe(0);
    }
    saveBest('p', 20);
    expect(readBests(['p']).get('p')).toBe(20);
  });
});

describe('hasStarted', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null, getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  });
  it('お題を開いただけなら false、図を描くか採点したら true', () => {
    expect(hasStarted()).toBe(false);
    saveDraft('p', blank);
    store.set('dojo:custom-problems', '[]');
    expect(hasStarted()).toBe(false);
    saveDraft('p', drawn);
    expect(hasStarted()).toBe(true);
    // 採点したあとに開き直して、白紙になった人
    store.clear();
    saveDraft('p', blank);
    saveGraded('p', drawn);
    expect(hasStarted()).toBe(true);
    store.clear();
    saveBest('p', 0);
    expect(hasStarted()).toBe(true);
  });
  it('保存が止められているブラウザでも落ちない', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(hasStarted()).toBe(false);
  });
});

describe('sameContent', () => {
  it('動かしただけ、設定を付けて外しただけなら同じ図。設定や矢印を変えたら違う図', () => {
    const [user, s3] = drawn.nodes;
    expect(sameContent(drawn, { ...drawn, nodes: [{ ...user, x: 300, w: 200 }, s3] })).toBe(true);
    expect(sameContent(drawn, { ...drawn, nodes: [{ ...user, options: { any: false } }, s3] })).toBe(true);
    expect(sameContent(drawn, { ...drawn, nodes: [user, { ...s3, options: {} }] })).toBe(false);
    expect(sameContent(drawn, { ...drawn, edges: [] })).toBe(false);
  });

  it('枠（VPCなど）を出入りさせたら違う図。枠の中で動かしただけなら同じ図', () => {
    const vpc = { ...node('v', 'vpc'), w: 400, h: 300 };
    const at = (x: number) => ({ nodes: [vpc, node('e', 'ec2', {}, x)], edges: [] });
    expect(sameContent(at(20), at(200))).toBe(true);
    expect(sameContent(at(20), at(600))).toBe(false);
  });
});

describe('openDraft', () => {
  it('採点前の途中の図は、続きから開く', () => {
    saveDraft('p', drawn);
    expect(openDraft('p')).toEqual({ diagram: drawn, previous: null });
    expect(openDraft('other')).toEqual({ diagram: blank, previous: null });
  });

  it('採点した図は白紙から始め、前回の図として残す', () => {
    saveDraft('p', drawn);
    saveGraded('p', drawn);
    expect(openDraft('p')).toEqual({ diagram: blank, previous: drawn });
    // 白紙で開いて保存されたあとも、前回の図は残る
    saveDraft('p', blank);
    expect(openDraft('p')).toEqual({ diagram: blank, previous: drawn });
  });

  it('採点後に位置を動かしただけなら白紙、設定や矢印を変えたら続きから開く', () => {
    saveGraded('p', drawn);
    saveDraft('p', { ...drawn, nodes: [node('u', 'user', {}, 300), drawn.nodes[1]] });
    expect(openDraft('p').diagram).toEqual(blank);
    // オフにした設定は false で残る
    const noOption = { ...drawn, nodes: [drawn.nodes[0], node('s', 's3', { versioning: false })] };
    saveDraft('p', noOption);
    expect(openDraft('p').diagram.nodes).toHaveLength(2);
    saveDraft('p', { ...drawn, edges: [] });
    expect(openDraft('p').diagram.nodes).toHaveLength(2);
  });

  it('白紙を採点しても前回の図を消さず、壊れたデータは無視する', () => {
    saveGraded('p', drawn);
    saveGraded('p', blank);
    expect(openDraft('p').previous).toEqual(drawn);
    store.set('dojo:draft:p', '{');
    store.set('dojo:graded:p', '{"nodes":1}');
    expect(openDraft('p')).toEqual({ diagram: blank, previous: null });
  });
});

describe('openReason', () => {
  it('書いている途中の答えは続きから、見比べた答えは白紙から開く', () => {
    saveReason('p', 'q', { text: '途中', compared: '' });
    expect(openReason('p', 'q')).toEqual({ text: '途中', compared: '' });
    expect(openReason('p', 'other')).toEqual({ text: '', compared: '' });
    saveReason('p', 'q', { text: '答え', compared: '答え' });
    expect(openReason('p', 'q')).toEqual({ text: '', compared: '答え' });
  });

  it('壊れたデータは無視し、長すぎるものは切る', () => {
    for (const bad of ['{', 'null', '"a"', '{"text":1,"compared":""}', '{"text":"a"}']) {
      store.set('dojo:reason:p:q', bad);
      expect(openReason('p', 'q')).toEqual({ text: '', compared: '' });
    }
    store.set('dojo:reason:p:q', JSON.stringify({ text: 'あ'.repeat(5000), compared: '' }));
    expect(openReason('p', 'q').text).toHaveLength(REASON_MAX);
  });
});

describe('claimReasons', () => {
  const answer = (text: string, compared = '') => ({ text, compared });
  beforeEach(() => {
    vi.stubGlobal('localStorage', { get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null, getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
  });

  it('ログインする前の答えを、開いていないお題の分もその人のものにし、ほかの人には出さない', () => {
    saveReason('p', 'q', answer('途中'));
    saveReason('p2', 'q', answer('答え', '答え'));
    claimReasons('me');
    expect(openReason('p', 'q', 'me')).toEqual(answer('途中'));
    expect(openReason('p2', 'q', 'me')).toEqual(answer('', '答え'));
    for (const who of [null, 'other']) for (const p of ['p', 'p2']) expect(openReason(p, 'q', who)).toEqual(answer(''));
  });
  it('ログアウトして別の人が使っても、本人の答えは残る', () => {
    saveReason('p', 'q', answer('私の答え'), 'me');
    saveReason('p', 'q', answer('次の人の答え'));
    claimReasons('other');
    expect(openReason('p', 'q', 'me')).toEqual(answer('私の答え'));
    expect(openReason('p', 'q', 'other')).toEqual(answer('次の人の答え'));
  });
  it('すでに答えがあれば、ログインする前の答えを書きかけにし、前の答えも残す', () => {
    saveReason('p', 'q', answer('前', '前'), 'me');
    saveReason('p', 'q', answer('新しい'));
    claimReasons('me');
    expect(openReason('p', 'q', 'me')).toEqual(answer('新しい', '前'));
  });
  it('同じ答えや空の答えでは、その人の答えを変えない', () => {
    for (const same of [answer('前'), answer('', '前'), answer(' ')]) {
      saveReason('p', 'q', answer('前', 'もっと前'), 'me');
      saveReason('p', 'q', same);
      claimReasons('me');
      expect(openReason('p', 'q', 'me')).toEqual(answer('前', 'もっと前'));
      expect([...store.keys()]).toEqual(['dojo:@me:reason:p:q']);
    }
  });
  it('移せなければ、もとの答えを消さない', () => {
    saveReason('p', 'q', answer('途中'));
    vi.stubGlobal('localStorage', { ...localStorage, length: 1, key: () => 'dojo:reason:p:q', setItem: () => { throw new Error('quota'); } });
    claimReasons('me');
    expect(openReason('p', 'q')).toEqual(answer('途中'));
  });
  it('保存が止められているブラウザでも落ちない', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(() => claimReasons('me')).not.toThrow();
  });
});
