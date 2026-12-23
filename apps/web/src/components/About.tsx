/** 問い合わせ先。変えるときはここだけ直す（null にすると欄を出さない） */
export const CONTACT: { label: string; url: string } | null = { label: 'X（@sota_inf）', url: 'https://x.com/sota_inf' };

/**
 * このアプリについて（保存する情報と使い道）。
 * 実際の動きと食い違わないよう、保存するものや送り先を変えたらここも直すこと
 */
export function About({ contact = CONTACT }: { contact?: { label: string; url: string } | null }) {
  return (
    <main className="list about">
      <h1>このアプリについて</h1>
      <p>AWSの構成図を描く練習をするためのアプリです。個人が開発・運営しています。</p>

      <h2>保存する情報</h2>
      <ul>
        <li>ログインしないとき: 描きかけの図を、お使いのブラウザの中だけに保存します。</li>
        <li>ログインしたとき: メールアドレス、採点した図・点数・日時、AIレビューを使った回数を、AWSの東京リージョンに保存します。</li>
        <li>パスワードはAWSのログインサービス（Amazon Cognito）が管理します。運営者は見られません。</li>
      </ul>

      <h2>使い道</h2>
      <ul>
        <li>メールアドレスは、ログインと、確認コードの送信に使います。</li>
        <li>図と点数は、履歴と最高点の表示に使います。</li>
        <li>接続元の情報（IPアドレスなど）は、不正なアクセスを防ぐために使います。</li>
        <li>広告やアクセス分析のためのしくみは入れていません。</li>
      </ul>

      <h2>AIレビュー</h2>
      <p>
        「AIに講評してもらう」を押したときだけ、お題と採点結果、図に置いたサービス・設定・矢印を、AWSのAIサービス（Amazon Bedrock）に送ります。処理は日本国内（東京か大阪）で行われます。
        メールアドレスは送りません。講評には誤りが含まれることがあります。
      </p>

      {contact && (
        <>
          <h2>お問い合わせ</h2>
          <p>
            登録した情報の削除や、アプリへのご意見は、<a href={contact.url} target="_blank" rel="noreferrer">{contact.label}</a> でご連絡ください。
            ほかの人にも見える投稿には、メールアドレスなどの個人情報を書かないでください。
          </p>
        </>
      )}
      <p><a href="#/">お題の一覧へ戻る</a></p>
    </main>
  );
}
