/** 新規登録を断る理由。画面の文言はこれで出し分ける。登録済みかどうかが分かる理由は作らない */
export type SignUpErrorCode =
  /** 持ち主が新規登録を閉じている */
  | 'signup_closed'
  | 'invalid_email'
  /** 同じ接続元からの1日分を使い切った */
  | 'signup_ip_limit'
  /** 同じメールアドレスへの1日分を使い切った */
  | 'signup_email_limit'
  /** アプリ全体の1日分を使い切った（費用とメールの上限） */
  | 'signup_daily_limit'
  /** 数えられない、Cognito につながらないなど */
  | 'signup_unavailable';
