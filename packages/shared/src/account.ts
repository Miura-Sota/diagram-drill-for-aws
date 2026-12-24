/** 退会を進められない理由（DELETE /account） */
export type LeaveErrorCode =
  /** ログインの期限切れなど。ログインし直してもらう */
  | 'sign_in_again'
  /** Cognito につながらないなど。もう一度押せば続きから進む */
  | 'leave_unavailable';

/** 退会の手続きを始めた人の保存を断るときの理由 */
export const ACCOUNT_LEAVING = 'account_leaving';
