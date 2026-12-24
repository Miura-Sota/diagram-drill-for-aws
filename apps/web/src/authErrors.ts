import type { SignUpErrorCode } from '@dojo/shared';
import { ApiError } from './api';

const CLOSED = '今は新規登録を受け付けていません（登録済みの方はログインできます）';

/** 新規登録の受付（apps/api/src/signup.ts）が断った理由。1日の区切りは日本時間の18時 */
const SIGN_UP_MESSAGES: Record<SignUpErrorCode, string> = {
  signup_closed: CLOSED,
  invalid_email: 'メールアドレスの形が正しくありません。もう一度確かめてください',
  signup_ip_limit: '同じ接続元からの登録が、1日の上限に達しました。18時以降にもう一度試すか、別の回線でお試しください',
  signup_email_limit: 'このメールアドレスに送れる登録コードは、今日の上限に達しました。届いているメールを確かめるか、18時以降にもう一度試してください',
  signup_daily_limit: '今日の新規登録の受付は上限に達しました。18時以降にもう一度試してください（登録済みの方はログインできます）',
  signup_unavailable: '登録を受け付けられませんでした。少し待ってからもう一度試してください',
};

/** Cognito / Amplify のエラーを画面向けの日本語にする */
const MESSAGES: Record<string, string> = {
  NotAuthorizedException: 'メールアドレスかパスワードが違います',
  UserNotFoundException: 'メールアドレスかパスワードが違います',
  InvalidSignUpCode: '登録コードが違うか、期限（1日）が切れています',
  InvalidPasswordException: 'パスワードは8文字以上で、英大文字・英小文字・数字・記号をそれぞれ含めてください',
  CodeMismatchException: '確認コードが違います',
  ExpiredCodeException: '確認コードの期限が切れています。再送してください',
  LimitExceededException: '試行回数が多すぎます。しばらく待ってから試してください',
  TooManyRequestsException: '試行回数が多すぎます。しばらく待ってから試してください',
  CodeDeliveryFailureException: '確認メールを送れませんでした。メールアドレスを確かめて、もう一度試してください',
  EmptySignInUsername: 'メールアドレスを入力してください',
  EmptySignInPassword: 'パスワードを入力してください',
  EmptyConfirmSignUpCode: '確認コードを入力してください',
  EmptyResetPasswordUsername: 'メールアドレスを入力してください',
  EmptyConfirmResetPasswordUsername: 'メールアドレスを入力してください',
  EmptyConfirmResetPasswordNewPassword: '新しいパスワードを入力してください',
  EmptyConfirmResetPasswordConfirmationCode: '確認コードを入力してください',
  NetworkError: '通信できませんでした。接続を確認してください',
};

/** 退会が進まなかった理由。どの場合も、もう一度押せば続きから進む */
export function leaveErrorMessage(e: unknown): string {
  const name = (e as { name?: unknown } | null)?.name;
  if (name === 'UserChanged') return 'ログインしている人が、別のタブで変わりました。ページを読み込み直して、メールアドレスを確かめてください';
  if ((e instanceof ApiError && e.status === 401) || name === 'UserUnAuthenticatedException') {
    return 'ログインの期限が切れました。ログインし直して、もう一度退会してください。退会の途中でこの表示が出て、ログインできなくなっていれば、退会は済んでいます';
  }
  return '退会が途中で止まりました。通信を確かめて、もう一度「退会する」を押してください。続きから消します';
}

export function authErrorMessage(e: unknown): string {
  // Cognito の標準のメールは、アプリ全体で1日に送れる数が決まっている。本人の試行回数とは関係ないので、分けて伝える
  if (e instanceof Error && e.name === 'LimitExceededException' && /daily email limit/i.test(e.message)) {
    return '今日はアプリから送れる確認メールの上限に達しました。18時以降にもう一度試してください';
  }
  if (e instanceof ApiError) {
    if (e.code && Object.hasOwn(SIGN_UP_MESSAGES, e.code)) return SIGN_UP_MESSAGES[e.code as SignUpErrorCode];
    // API Gateway の流量の上限。理由（code）は付かない
    if (e.status === 429) return '登録の申し込みが混み合っています。少し待ってからもう一度試してください';
  }
  const name = typeof e === 'object' && e !== null && 'name' in e ? String((e as { name: unknown }).name) : '';
  return Object.hasOwn(MESSAGES, name) ? MESSAGES[name] : 'うまくいきませんでした。もう一度試してください';
}
