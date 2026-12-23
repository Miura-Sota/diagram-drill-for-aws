import { Amplify } from 'aws-amplify';
import {
  confirmResetPassword,
  confirmSignUp,
  fetchAuthSession,
  getCurrentUser,
  resendSignUpCode,
  resetPassword,
  signIn,
  signOut,
  signUp,
} from 'aws-amplify/auth';
import type { AppConfig } from './config';

export interface User {
  email: string;
}

export interface Auth {
  current(): Promise<User | null>;
  /** 'confirm' はメールの確認コード入力が必要 */
  signIn(email: string, password: string): Promise<'done' | 'confirm'>;
  signUp(email: string, password: string): Promise<'done' | 'confirm'>;
  confirm(email: string, code: string): Promise<void>;
  resend(email: string): Promise<void>;
  /** パスワード再設定の確認コードをメールで送る */
  forgot(email: string): Promise<void>;
  resetPassword(email: string, code: string, newPassword: string): Promise<void>;
  signOut(): Promise<void>;
  idToken(): Promise<string | null>;
}

/** Amplify（Cognito）を使う認証。設定があるときだけ動的に読み込まれる */
export function createAuth(cfg: AppConfig): Auth {
  Amplify.configure({
    Auth: { Cognito: { userPoolId: cfg.userPoolId, userPoolClientId: cfg.userPoolClientId, loginWith: { email: true } } },
  });
  return {
    async current() {
      try {
        const u = await getCurrentUser();
        return { email: u.signInDetails?.loginId ?? u.username };
      } catch {
        return null;
      }
    },
    async signIn(email, password) {
      const r = await signIn({ username: email, password });
      if (r.isSignedIn) return 'done';
      if (r.nextStep.signInStep === 'CONFIRM_SIGN_UP') return 'confirm';
      throw new Error(`unsupported sign-in step: ${r.nextStep.signInStep}`);
    },
    async signUp(email, password) {
      const r = await signUp({ username: email, password, options: { userAttributes: { email } } });
      return r.nextStep.signUpStep === 'CONFIRM_SIGN_UP' ? 'confirm' : 'done';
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
    async idToken() {
      const s = await fetchAuthSession();
      return s.tokens?.idToken?.toString() ?? null;
    },
  };
}
