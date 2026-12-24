/** Cognito / Amplify のエラーを画面向けの日本語にする */
const MESSAGES: Record<string, string> = {
  NotAuthorizedException: 'メールアドレスかパスワードが違います',
  UserNotFoundException: 'メールアドレスかパスワードが違います',
  UsernameExistsException: 'このメールアドレスはすでに登録されています',
  InvalidPasswordException: 'パスワードは8文字以上で、英大文字・英小文字・数字・記号をそれぞれ含めてください',
  CodeMismatchException: '確認コードが違います',
  ExpiredCodeException: '確認コードの期限が切れています。再送してください',
  LimitExceededException: '試行回数が多すぎます。しばらく待ってから試してください',
  TooManyRequestsException: '試行回数が多すぎます。しばらく待ってから試してください',
  CodeDeliveryFailureException: '確認メールを送れませんでした。メールアドレスを確かめて、もう一度試してください',
  EmptySignInUsername: 'メールアドレスを入力してください',
  EmptySignInPassword: 'パスワードを入力してください',
  EmptySignUpUsername: 'メールアドレスを入力してください',
  EmptySignUpPassword: 'パスワードを入力してください',
  EmptyConfirmSignUpCode: '確認コードを入力してください',
  EmptyResetPasswordUsername: 'メールアドレスを入力してください',
  EmptyConfirmResetPasswordUsername: 'メールアドレスを入力してください',
  EmptyConfirmResetPasswordNewPassword: '新しいパスワードを入力してください',
  EmptyConfirmResetPasswordConfirmationCode: '確認コードを入力してください',
  NetworkError: '通信できませんでした。接続を確認してください',
};

export function authErrorMessage(e: unknown): string {
  // Cognito の標準のメールは、アプリ全体で1日に送れる数が決まっている。本人の試行回数とは関係ないので、分けて伝える
  if (e instanceof Error && e.name === 'LimitExceededException' && /daily email limit/i.test(e.message)) {
    return '今日はアプリから送れる確認メールの上限に達しました。時間をおいて、明日もう一度試してください';
  }
  // 1日の登録数の上限（apps/api/src/preSignUp.ts）
  if (e instanceof Error && e.name === 'UserLambdaValidationException' && e.message.includes('signup_daily_limit')) {
    return '今日の新規登録の受付は上限に達しました。明日もう一度試してください（登録済みの方はログインできます）';
  }
  // 持ち主が Cognito の画面で新規登録を止めているとき。パスワード違いと同じ名前で届く
  if (e instanceof Error && e.name === 'NotAuthorizedException' && /sign ?up is not permitted/i.test(e.message)) {
    return '今は新規登録を受け付けていません。時間をおいて、もう一度試してください（登録済みの方はログインできます）';
  }
  const name = typeof e === 'object' && e !== null && 'name' in e ? String((e as { name: unknown }).name) : '';
  return Object.hasOwn(MESSAGES, name) ? MESSAGES[name] : 'うまくいきませんでした。もう一度試してください';
}
