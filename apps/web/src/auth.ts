import { Amplify } from 'aws-amplify';
import {
  confirmResetPassword,
  confirmSignIn,
  confirmSignUp,
  fetchAuthSession,
  getCurrentUser,
  resendSignUpCode,
  resetPassword,
  signIn,
  signOut,
} from 'aws-amplify/auth';
import { requestLeave, requestSignUp } from './api';
import type { AppConfig } from './config';

export interface User {
  /** 利用者の番号（Cognito の sub）。メールアドレスと違い、変わらない */
  id: string;
  email: string;
}

export interface Auth {
  current(): Promise<User | null>;
  /**
   * - confirm: メールの確認コード入力が必要（前の登録方法で、確認が済んでいない人）
   * - newPassword: 登録コードでログインしようとした。completeSignUp で本当のパスワードを決める
   */
  signIn(email: string, password: string): Promise<'done' | 'confirm' | 'newPassword'>;
  /** 新規登録を申し込む。登録コードがメールで届く */
  signUp(email: string): Promise<void>;
  /** 登録コードを確かめ、パスワードを決めてログインする。コードが違えば name が InvalidSignUpCode のエラー */
  completeSignUp(email: string, code: string, newPassword: string): Promise<void>;
  confirm(email: string, code: string): Promise<void>;
  resend(email: string): Promise<void>;
  /** パスワード再設定の確認コードをメールで送る */
  forgot(email: string): Promise<void>;
  resetPassword(email: string, code: string, newPassword: string): Promise<void>;
  signOut(): Promise<void>;
  /**
   * 退会する。保存したデータとアカウントを消し、この端末のログインも終わらせる。
   * email は画面に出ている人。別のタブでほかの人に入れ替わっていたら、消さずに name が UserChanged のエラー
   */
  leave(email: string): Promise<void>;
  /** owner を渡すと、別のタブでほかの人に入れ替わっていたときは null */
  idToken(owner?: string): Promise<string | null>;
}

const NEW_PASSWORD = 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED';

/** Amplify（Cognito）を使う認証。設定があるときだけ動的に読み込まれる */
export function createAuth(cfg: AppConfig): Auth {
  Amplify.configure({
    Auth: { Cognito: { userPoolId: cfg.userPoolId, userPoolClientId: cfg.userPoolClientId, loginWith: { email: true } } },
  });
  return {
    async current() {
      try {
        const u = await getCurrentUser();
        return { id: u.userId, email: u.signInDetails?.loginId ?? u.username };
      } catch {
        return null;
      }
    },
    async signIn(email, password) {
      const r = await signIn({ username: email, password });
      if (r.isSignedIn) return 'done';
      if (r.nextStep.signInStep === 'CONFIRM_SIGN_UP') return 'confirm';
      if (r.nextStep.signInStep === NEW_PASSWORD) return 'newPassword';
      throw new Error(`unsupported sign-in step: ${r.nextStep.signInStep}`);
    },
    async signUp(email) {
      await requestSignUp(cfg.apiUrl, email);
    },
    async completeSignUp(email, code, newPassword) {
      // 登録コードは Cognito の仮のパスワード。本当のパスワードは、ここから Cognito へ直接送る（アプリの API は通らない）
      const r = await signIn({ username: email, password: code }).catch((e: unknown) => {
        throw (e as { name?: unknown } | null)?.name === 'NotAuthorizedException' ? Object.assign(new Error('invalid sign-up code'), { name: 'InvalidSignUpCode' }) : e;
      });
      if (r.nextStep.signInStep !== NEW_PASSWORD) throw new Error(`unsupported sign-in step: ${r.nextStep.signInStep}`);
      const done = await confirmSignIn({ challengeResponse: newPassword });
      if (!done.isSignedIn) throw new Error(`unsupported sign-in step: ${done.nextStep.signInStep}`);
    },
    async confirm(email, code) {
      await confirmSignUp({ username: email, confirmationCode: code });
    },
    async resend(email) {
      await resendSignUpCode({ username: email });
    },
    async forgot(email) {
      await resetPassword({ username: email });
    },
    async resetPassword(email, code, newPassword) {
      await confirmResetPassword({ username: email, confirmationCode: code, newPassword });
    },
    async signOut() {
      await signOut();
    },
    async leave(email) {
      // ログインが切れていると、getCurrentUser が失敗する
      const { tokens } = await fetchAuthSession();
      const u = await getCurrentUser();
      if ((u.signInDetails?.loginId ?? u.username) !== email || tokens?.accessToken.payload.sub !== u.userId) {
        throw Object.assign(new Error('signed-in user has changed'), { name: 'UserChanged' });
      }
      await requestLeave(cfg.apiUrl, tokens.accessToken.toString());
      // もうアカウントは無い。端末に残ったログインの情報だけを消す
      await signOut().catch(() => undefined);
    },
    async idToken(owner) {
      const token = (await fetchAuthSession()).tokens?.idToken;
      if (!token || (owner && token.payload.sub !== owner)) return null;
      return token.toString();
    },
  };
}
