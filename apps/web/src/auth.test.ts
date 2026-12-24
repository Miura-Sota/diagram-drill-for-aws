import { beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmSignIn, signIn } from 'aws-amplify/auth';
import { createAuth } from './auth';

vi.mock('aws-amplify', () => ({ Amplify: { configure: vi.fn() } }));
vi.mock('aws-amplify/auth', () => ({ signIn: vi.fn(), confirmSignIn: vi.fn() }));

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
