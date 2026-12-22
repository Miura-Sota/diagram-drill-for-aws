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
  EmptySignInUsername: 'メールアドレスを入力してください',
  EmptySignInPassword: 'パスワードを入力してください',
  EmptySignUpUsername: 'メールアドレスを入力してください',
  EmptySignUpPassword: 'パスワードを入力してください',
  EmptyConfirmSignUpCode: '確認コードを入力してください',
  NetworkError: '通信できませんでした。接続を確認してください',
};

export function authErrorMessage(e: unknown): string {
  const name = typeof e === 'object' && e !== null && 'name' in e ? String((e as { name: unknown }).name) : '';
  return Object.hasOwn(MESSAGES, name) ? MESSAGES[name] : 'うまくいきませんでした。もう一度試してください';
}
