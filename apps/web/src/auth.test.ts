import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmSignIn, fetchAuthSession, getCurrentUser, signIn, signOut } from 'aws-amplify/auth';
import { createAuth } from './auth';

vi.mock('aws-amplify', () => ({ Amplify: { configure: vi.fn() } }));
vi.mock('aws-amplify/auth', () => ({ signIn: vi.fn(), confirmSignIn: vi.fn(), signOut: vi.fn(), fetchAuthSession: vi.fn(), getCurrentUser: vi.fn() }));

const auth = createAuth({ apiUrl: 'https://api.example.com', userPoolId: 'ap-northeast-1_AbC123', userPoolClientId: 'abc', aiReview: false, signUp: true });
const step = (signInStep: string) => ({ isSignedIn: signInStep === 'DONE', nextStep: { signInStep } }) as Awaited<ReturnType<typeof signIn>>;
const NEW_PASSWORD = 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED';

beforeEach(() => vi.resetAllMocks());

describe('登録コードでのログイン', () => {
  it('ログイン画面に登録コードを入れたら、パスワードを決める画面へ進める。ふつうのログインは変わらない', async () => {
    vi.mocked(signIn).mockResolvedValueOnce(step(NEW_PASSWORD)).mockResolvedValueOnce(step('DONE')).mockResolvedValueOnce(step('CONFIRM_SIGN_UP'));
    expect(await auth.signIn('a@example.com', 'code')).toBe('newPassword');
    expect(await auth.signIn('a@example.com', 'password')).toBe('done');
    expect(await auth.signIn('a@example.com', 'password')).toBe('confirm');
  });

  it('コードを確かめてから、決めたパスワードを Cognito へ送る', async () => {
    vi.mocked(signIn).mockResolvedValue(step(NEW_PASSWORD));
    vi.mocked(confirmSignIn).mockResolvedValue(step('DONE'));
    await auth.completeSignUp('a@example.com', 'code', 'NewPassw0rd!');
    expect(signIn).toHaveBeenCalledWith({ username: 'a@example.com', password: 'code' });
    expect(confirmSignIn).toHaveBeenCalledWith({ challengeResponse: 'NewPassw0rd!' });
  });

  it('コードが違うときは、パスワード違いと分けて伝える。ほかの失敗はそのまま伝える', async () => {
    vi.mocked(signIn).mockRejectedValueOnce(Object.assign(new Error(), { name: 'NotAuthorizedException' })).mockRejectedValueOnce(Object.assign(new Error(), { name: 'NetworkError' }));
    await expect(auth.completeSignUp('a@example.com', 'x', 'NewPassw0rd!')).rejects.toMatchObject({ name: 'InvalidSignUpCode' });
    await expect(auth.completeSignUp('a@example.com', 'x', 'NewPassw0rd!')).rejects.toMatchObject({ name: 'NetworkError' });
    expect(confirmSignIn).not.toHaveBeenCalled();
  });
});

describe('退会', () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ done: true })));
  /** この端末のログインの情報（タブどうしで共有される） */
  const signedInAs = (email: string, sub: string, tokenSub = sub) => {
    vi.mocked(getCurrentUser).mockResolvedValue({ username: sub, userId: sub, signInDetails: { loginId: email } });
    vi.mocked(fetchAuthSession).mockResolvedValue({ tokens: { accessToken: { payload: { sub: tokenSub }, toString: () => `access-${tokenSub}` }, idToken: { payload: {}, toString: () => 'id' } } });
    vi.mocked(signOut).mockResolvedValue(undefined);
  };
  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('画面に出ている人のアクセストークンで頼み、消えてからこの端末のログインを終わらせる', async () => {
    signedInAs('a@example.com', 'user-a');
    fetchMock.mockImplementationOnce(async () => (expect(signOut).not.toHaveBeenCalled(), new Response(JSON.stringify({ done: true }))));
    await auth.leave('a@example.com');
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.com/account', { method: 'DELETE', headers: { Authorization: 'Bearer access-user-a' } });
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('別のタブでほかの人に入れ替わっていたら、消さない', async () => {
    signedInAs('b@example.com', 'user-b');
    await expect(auth.leave('a@example.com')).rejects.toMatchObject({ name: 'UserChanged' });
    signedInAs('a@example.com', 'user-a', 'user-b');
    await expect(auth.leave('a@example.com')).rejects.toMatchObject({ name: 'UserChanged' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('断られたら、ログインを終わらせずに伝える', async () => {
    signedInAs('a@example.com', 'user-a');
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ code: 'sign_in_again' }), { status: 401 }));
    await expect(auth.leave('a@example.com')).rejects.toMatchObject({ status: 401 });
    expect(signOut).not.toHaveBeenCalled();
  });
});

describe('トークン', () => {
  it('別のタブでほかの人に入れ替わっていたら、渡さない', async () => {
    const token = { payload: { sub: 'me' }, toString: () => 'id-me' };
    vi.mocked(fetchAuthSession).mockResolvedValue({ tokens: { accessToken: token, idToken: token } });
    expect(await auth.idToken('other')).toBeNull();
    expect(await auth.idToken('me')).toBe('id-me');
    expect(await auth.idToken()).toBe('id-me');
  });
});
