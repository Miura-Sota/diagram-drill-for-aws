// ログインしている人の動きを確かめる（verify.mjs から呼ぶ）。本物の AWS とアカウントは使わない。
// API は apps/api のコードをそのまま動かし、その外側の Cognito と DynamoDB だけを、手元のメモリーの中でまねる。
import { randomUUID } from 'node:crypto';

// ---- まねた AWS ----

/** このアプリが使う条件の書き方だけを読む。知らない書き方は、通したことにせず失敗にする */
function meets(row, { ConditionExpression: text, ExpressionAttributeNames: names = {}, ExpressionAttributeValues: values = {} }) {
  if (!text) return true;
  const attr = (name) => row?.[name.startsWith('#') ? names[name] : name];
  return text.split(' OR ').some((part) => {
    const exists = /^attribute_(not_)?exists\(([#\w]+)\)$/.exec(part);
    if (exists) return (attr(exists[2]) === undefined) === Boolean(exists[1]);
    const [, name, sign, value] = /^([#\w]+) ([=<>]) (:\w+)$/.exec(part) ?? [];
    if (!name) throw new Error(`まねた DynamoDB が知らない条件: ${text}`);
    const [a, b] = [attr(name), values[value]];
    return a !== undefined && (sign === '=' ? a === b : sign === '<' ? a < b : a > b);
  });
}

function fakeTable() {
  const rows = new Map();
  const at = ({ pk, sk }) => `${pk}|${sk}`;
  const failure = (name, more) => Object.assign(new Error(name), { name, ...more });
  const write = (kind, input) => {
    if (kind === 'Put') rows.set(at(input.Item), structuredClone(input.Item));
    if (kind === 'Delete') rows.delete(at(input.Key));
    if (kind === 'Update') {
      const [, name, by] = /^ADD (#\w+) (:\w+)$/.exec(input.UpdateExpression) ?? [];
      if (!name) throw new Error(`まねた DynamoDB が知らない更新: ${input.UpdateExpression}`);
      const key = input.ExpressionAttributeNames[name];
      const row = rows.get(at(input.Key)) ?? { ...input.Key };
      rows.set(at(input.Key), { ...row, [key]: (row[key] ?? 0) + input.ExpressionAttributeValues[by] });
    }
  };
  return async ({ input, constructor: { name } }) => {
    if (name === 'PutCommand') {
      if (!meets(rows.get(at(input.Item)), input)) throw failure('ConditionalCheckFailedException');
      write('Put', input);
      return {};
    }
    if (name === 'TransactWriteCommand') {
      const items = input.TransactItems.map((item) => Object.entries(item)[0]);
      const ok = items.map(([, one]) => meets(rows.get(at(one.Item ?? one.Key)), one));
      if (ok.includes(false)) throw failure('TransactionCanceledException', { CancellationReasons: ok.map((o) => ({ Code: o ? 'None' : 'ConditionalCheckFailed' })) });
      for (const [kind, one] of items) write(kind, one);
      return {};
    }
    if (name !== 'QueryCommand') throw new Error(`まねた DynamoDB が知らない命令: ${name}`);
    const { ':pk': pk, ':sk': sk } = input.ExpressionAttributeValues;
    const prefix = input.KeyConditionExpression.includes('begins_with(sk, :sk)');
    if (!prefix && !input.KeyConditionExpression.endsWith('sk = :sk')) throw new Error(`まねた DynamoDB が知らない読み方: ${input.KeyConditionExpression}`);
    const found = [...rows.values()].filter((r) => r.pk === pk && (prefix ? r.sk.startsWith(sk) : r.sk === sk)).sort((a, b) => (a.sk < b.sk ? -1 : 1));
    if (input.ScanIndexForward === false) found.reverse();
    return { Items: structuredClone(found.slice(0, input.Limit)) };
  };
}

/** ログインのやりとりだけをまねた Cognito。メールアドレスごとに別の人になり、パスワードは確かめない */
function fakeCognito(clientId) {
  const people = new Map();
  /** 出したトークンと、だれのものか */
  const issued = new Map();
  const token = (sub, use, claims) => {
    const now = Math.floor(Date.now() / 1000);
    const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const text = [part({ alg: 'none' }), part({ sub, token_use: use, iat: now, auth_time: now, exp: now + 3600, jti: randomUUID(), origin_jti: randomUUID(), ...claims }), 'x'].join('.');
    issued.set(text, { sub, use });
    return text;
  };
  const answer = (target, body) => {
    if (target === 'InitiateAuth' && body.AuthFlow === 'USER_SRP_AUTH') {
      const name = body.AuthParameters.USERNAME;
      return { ChallengeName: 'PASSWORD_VERIFIER', ChallengeParameters: { USERNAME: name, USER_ID_FOR_SRP: name, SALT: 'a1b2c3d4', SRP_B: '1234567890abcdef'.repeat(8), SECRET_BLOCK: 'dmVyaWZ5' } };
    }
    if (target === 'RespondToAuthChallenge' && body.ChallengeName === 'PASSWORD_VERIFIER') {
      const email = body.ChallengeResponses.USERNAME;
      if (!people.has(email)) people.set(email, randomUUID());
      const sub = people.get(email);
      return { ChallengeParameters: {}, AuthenticationResult: { AccessToken: token(sub, 'access', { username: sub, client_id: clientId }), IdToken: token(sub, 'id', { email, aud: clientId, 'cognito:username': sub }), RefreshToken: randomUUID(), ExpiresIn: 3600, TokenType: 'Bearer' } };
    }
    if (target === 'RevokeToken') return {};
    throw new Error(`まねた Cognito が知らない頼み: ${target}`);
  };
  return { answer, whose: (text) => (issued.get(text)?.use === 'id' ? issued.get(text).sub : null) };
}

/** 画面からの /cognito と /api への通信に答える。createHandler は apps/api のもの */
export function fakeBackend(createHandler, clientId) {
  const cognito = fakeCognito(clientId);
  const handler = createHandler(fakeTable(), 'verify');
  return async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    const reply = (status, text) => res.writeHead(status, { 'content-type': 'application/json' }).end(text);
    try {
      if (url.pathname === '/cognito') return reply(200, JSON.stringify(cognito.answer(String(req.headers['x-amz-target']).split('.').at(-1), JSON.parse(body))));
      // 本物と同じく、ログインの確かめは API の手前（API Gateway）でする
      const sub = cognito.whose(req.headers.authorization?.replace(/^Bearer /, ''));
      if (!sub) return reply(401, '{"message":"Unauthorized"}');
      const [, route, id] = /^\/api(\/[\w-]+)(?:\/([^/]+))?$/.exec(url.pathname) ?? [];
      const r = await handler({
        routeKey: `${req.method} ${route}${id ? '/{id}' : ''}`,
        pathParameters: id ? { id: decodeURIComponent(id) } : undefined,
        queryStringParameters: Object.fromEntries(url.searchParams),
        body,
        isBase64Encoded: false,
        requestContext: { authorizer: { jwt: { claims: { sub } } } },
      });
      reply(r.statusCode, r.body);
    } catch (e) {
      console.error(e);
      reply(500, '{"message":"fake backend failed"}');
    }
  };
}

/** ページの中で、開くたびに最初に動かす。Cognito への通信を、手元のまねたものへ向ける */
export function toFakeCognito() {
  const real = window.fetch;
  window.fetch = (input, init) => real(String(input?.url ?? input).startsWith('https://cognito-idp.') ? '/cognito' : input, init);
}

// ---- 確かめること ----

const CANVAS = 'svg.canvas.editable';

/** 2つの端末（PCとスマホ）で同じアカウントを使い、図・点数・お題が引き継がれるかを確かめる */
export async function accountFlow({ pc, phone, url, shared, problem, step, openProblem, Fail }) {
  const [first, second] = ['first@example.com', 'second@example.com'];
  const has = (selector) => Boolean(document.querySelector(selector));
  const icons = (page) => page.run((s) => [...document.querySelectorAll(`${s} rect.node-box ~ .node-label`)].map((e) => e.textContent).join('、'), CANVAS);
  const showsIcons = (page, what, want) =>
    page.until(`${what}（図は「${want.join('、')}」のはず）`, (s, want) => {
      const got = [...document.querySelectorAll(`${s} rect.node-box ~ .node-label`)].map((e) => e.textContent);
      return got.join('、') === want && Boolean(document.querySelector('.practice h1'));
    }, CANVAS, want.join('、'));
  const add = async (page, service) => {
    const before = (await icons(page)).split('、').filter(Boolean);
    await page.tap(`サービス「${service.short}」`, '.palette-item', service.name);
    await showsIcons(page, `「${service.short}」が図に増えない`, [...before, service.short]);
  };
  const toList = async (page) => {
    await page.tap('画面の上の題名', 'a.brand');
    await page.until('一覧に戻らない', has, 'a.problem');
  };
  const reopen = async (page) => {
    await toList(page);
    await openProblem(page, problem);
  };
  const signIn = async (page, email) => {
    await page.until('「ログイン」のボタンが出ない', () => [...document.querySelectorAll('.account > button')].some((b) => b.textContent === 'ログイン' && !b.disabled));
    await page.tap('「ログイン」', '.account > button', 'ログイン');
    for (const [name, type, text] of [['メールアドレス', 'email', email], ['パスワード', 'password', 'Verify-0000']]) {
      await page.tap(`${name}の欄`, `dialog[open] input[type=${type}]`);
      await page.type(text);
    }
    await page.tap('ログインの画面の「ログイン」', 'dialog[open] button[type=submit]');
    await page.until('ログインした人のメールアドレスが出ない', (email) => document.querySelector('.account-link')?.title === email && !document.querySelector('dialog[open]'), email);
  };
  const signOut = async (page) => {
    await page.tap('「ログアウト」', '.account > button', 'ログアウト');
    await page.until('ログアウトしても、ログイン前の画面にならない', () => !document.querySelector('.account-link') && document.querySelector('.account > button')?.textContent === 'ログイン' && Boolean(document.querySelector('main h1')));
  };
  /** 選ぶ画面が出るのを待ち、「上の図」がもう一方の端末の図であることを見てから選ぶ */
  const choose = async (page, button, other) => {
    await page.until('どちらの図を使うかを選ぶ画面が出ない', has, '#other-draft');
    const shown = await page.run(() => [...document.querySelectorAll('section.answer:has(#other-draft) svg .node-label')].map((e) => e.textContent).join('、'));
    if (shown !== other.join('、')) throw new Fail(`もう一方の図が「${shown}」（「${other.join('、')}」のはず）`);
    await page.tap(`「${button}」`, 'section.answer .actions button', button);
    await page.until('選んでも、選ぶ画面が消えない', () => !document.querySelector('#other-draft'));
  };

  // 置いた順が分かるよう、別々のサービスを使う
  const services = problem.palette.map(shared.findService).filter((s) => !shared.isFrame({ serviceId: s.id }));
  if (services.length < 4) throw new Error(`サービスが4つ以上あるお題で確かめる: ${problem.id}`);
  const [a, b, c, d] = services;
  const names = (...list) => list.map((s) => s.short);

  await step('PC: ログインする前に描いた図が、ログインしても残る', async () => {
    await pc.goto(url);
    await pc.until('一覧が出ない', has, 'a.problem');
    await openProblem(pc, problem);
    await add(pc, a);
    await signIn(pc, first);
    await showsIcons(pc, 'ログインすると図が変わった', names(a));
  });
  await step('スマホ: 同じアカウントでログインすると、PCで描いた図の続きが出る', async () => {
    await toList(pc);
    await phone.goto(url);
    await phone.until('一覧が出ない', has, 'a.problem');
    await signIn(phone, first);
    await openProblem(phone, problem);
    await showsIcons(phone, 'PCで描いた図が出ない', names(a));
  });
  await step('スマホで描き足してアプリを裏に回すと、PCで続きが出る', async () => {
    await add(phone, b);
    await phone.run(() => {
      // ホーム画面に戻ったときに、ブラウザがページへ伝えることをまねる
      for (const state of ['hidden', 'visible']) {
        Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }
      delete document.visibilityState;
    });
    await openProblem(pc, problem);
    await showsIcons(pc, 'スマホで描き足した図が出ない', names(a, b));
  });
  await step('両方で描くと、あとの端末で選ぶ画面が出て、ほかの端末の図を選べる', async () => {
    await add(pc, c);
    await add(phone, d);
    await reopen(pc);
    await reopen(phone);
    await choose(phone, '上の図（ほかの端末）を使う', names(a, b, c));
    await showsIcons(phone, '選んだ図にならない', names(a, b, c));
    await phone.tap('「元に戻す」', '.undo-controls [aria-label="元に戻す"]');
    await showsIcons(phone, '「元に戻す」で、選ぶ前の図に戻らない', names(a, b, d));
    await phone.tap('「やり直す」', '.undo-controls [aria-label="やり直す"]');
    await showsIcons(phone, '「やり直す」で、選んだ図に戻らない', names(a, b, c));
  });
  await step('もう一度両方で描き、いま開いている図を選ぶと、もう一方の端末もその図になる', async () => {
    await add(phone, d);
    await add(pc, a);
    await reopen(phone);
    await reopen(pc);
    await choose(pc, '下の図（いま開いている図）を使う', names(a, b, c, d));
    await showsIcons(pc, '選んだ図にならない', names(a, b, c, a));
    await reopen(pc);
    await reopen(phone);
    await showsIcons(phone, 'PCで選んだ図が出ない', names(a, b, c, a));
  });
  await step('ログアウトすると図が消え、ほかの人には出ず、ログインし直すと戻る', async () => {
    await signOut(pc);
    await showsIcons(pc, 'ログアウトしたのに、図が残っている', []);
    const left = await pc.run(() => Object.keys(localStorage).filter((k) => /^dojo:.*(draft|graded):/.test(k) || k.startsWith('CognitoIdentityServiceProvider.')));
    if (left.length > 0) throw new Fail(`ログアウトしたのに、ブラウザに残っている: ${left.join('、')}`);
    await signIn(pc, second);
    await reopen(pc);
    await pc.until('ほかの人の履歴が「まだ提出がありません」にならない', () => Boolean(document.querySelector('.history')?.textContent.includes('まだ提出がありません')));
    await showsIcons(pc, 'ほかの人に、前の人の図が出ている', []);
    await signOut(pc);
    await signIn(pc, first);
    await showsIcons(pc, 'ログインし直しても、図が戻らない', names(a, b, c, a));
  });
  await step('採点すると、「まだ解いていないものだけ」から、もう一方の端末でも消える', async () => {
    const total = shared.PROBLEMS.length;
    const listed = (page, what, n) =>
      page.until(`${what}（${total}問のうち${n}問のはず）`, (id, total, n) => document.querySelector('.filter-result p')?.textContent === `${total}問のうち${n}問` && document.querySelectorAll('.problem-list a[href^="/p/"]').length === n && Boolean(document.querySelector(`a.problem[href="/p/${id}"]`)) === (n === total), problem.id, total, n);
    await toList(pc);
    await pc.tap('「まだ解いていないものだけ」', '.filters .option');
    await listed(pc, '採点する前から、お題が減っている', total);
    await phone.tap('「採点する」', '.actions button', '採点する', 'end');
    await phone.until('「結果を保存しました」が出ない', () => [...document.querySelectorAll('.result [role=status]')].some((e) => e.textContent === '結果を保存しました'));
    await toList(phone);
    await phone.until('一覧に最高点が出ない', (id) => document.querySelector(`a.problem[href="/p/${id}"] .best`)?.textContent.startsWith('最高'), problem.id);
    await phone.tap('「まだ解いていないものだけ」', '.filters .option');
    await listed(phone, '採点したお題が消えない', total - 1);
    await pc.reload();
    await listed(pc, 'スマホで採点したお題が、PCで消えない', total - 1);
    return `${total}問 → ${total - 1}問`;
  });
  await step('PCで作ったお題が、スマホの一覧にも出る', async () => {
    const title = '端末をまたぐか確かめるお題';
    await pc.tap('「自分でお題を作る」', '.list-head a[href="/new"]');
    await pc.until('お題を作る画面が開かない', has, '.custom-form');
    await pc.tap('題名の欄', '.custom-form input[type=text]');
    await pc.type(title);
    await pc.tap('要件の欄', '.custom-form textarea[rows="5"]');
    await pc.type('早く表示したい');
    await pc.run(() => document.querySelectorAll('.service-options input').forEach((e) => e.click()));
    await pc.until('採点する項目が出ない', has, '.check-group input');
    await pc.run(() => document.querySelector('.check-group input').click());
    await pc.tap('「作って描く」', '.custom-form button.primary');
    await pc.until('作ったお題が開かない', (t) => document.querySelector('.practice h1')?.textContent === t, title);
    await phone.reload();
    await phone.until('PCで作ったお題が、スマホに出ない', (t) => [...document.querySelectorAll('a.problem[href^="/my/"]')].some((e) => e.textContent.includes(t)), title);
  });
  await step('PC: ログインする前に書いた理由の答えが残り、ログアウトすると消え、本人にだけまた出る', async () => {
    const answer = '本人だけの答え';
    const shows = (what, want) => pc.until(`${what}（答えの欄は「${want}」のはず）`, (want) => document.querySelector('.reason textarea')?.value === want, want);
    await toList(pc);
    await signOut(pc);
    await openProblem(pc, problem);
    await pc.tap('「採点する」', '.actions button', '採点する', 'end');
    await pc.until('理由の質問が出ない', has, '.reasons:not([hidden])');
    await pc.tap('理由の質問', '.reason summary');
    await pc.tap('答えの欄', '.reason textarea');
    await pc.type(answer);
    await signIn(pc, first);
    await shows('ログインすると、書いた答えが消えた', answer);
    await signOut(pc);
    await shows('ログアウトしたのに、答えが残っている', '');
    await signIn(pc, second);
    await shows('ほかの人に、前の人の答えが出ている', '');
    await signOut(pc);
    await signIn(pc, first);
    await shows('ログインし直しても、答えが戻らない', answer);
    await pc.reload();
    await shows('開き直すと、答えが出ない', answer);
  });
  await step('スマホ: アカウントの画面でログアウトしても、画面が消えない', async () => {
    await phone.tap('アカウント', 'a.account-link');
    await phone.until('アカウントの画面が開かない', (email) => document.querySelector('main')?.textContent.includes(`${email} でログインしています`), first);
    await signOut(phone);
    await phone.until('「ログインしていません」が出ない', () => document.querySelector('main')?.textContent.includes('ログインしていません'));
  });
}
