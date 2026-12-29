import type { Diagram } from '@dojo/shared';
import type { DraftStatus, OtherDraft } from '../drafts';
import { Editor } from './Editor';

const REASONS: Record<Exclude<DraftStatus, 'ok'>, string> = {
  failed: '図をアカウントに保存できていません。このブラウザには残っていて、あとでもう一度保存します。',
  large: '図が大きすぎて、アカウントに保存できません。このブラウザの中だけに残ります。',
  leaving: '退会の途中なので、図をアカウントに保存していません。',
};

/** 図の保存について伝えること。両方の端末で描いていたら、どちらの図を使うか選んでもらう。無ければ何も出さない */
export function DraftNotice({ other, status, given, onChoose }: { other: OtherDraft | null; status: DraftStatus; given?: Diagram['nodes']; onChoose: (which: 'mine' | 'other') => void }) {
  if (!other) return status === 'ok' ? null : <p className="muted small" role="status">{REASONS[status]}</p>;
  const account = other.from === 'account';
  return (
    <section className="answer" aria-labelledby="other-draft">
      <h2 id="other-draft">{account ? 'ほかの端末でも、このお題の図を描いています' : 'ログインする前にも、このお題の図を描いています'}</h2>
      <p role="alert">どちらの図を使うか選んでください。選ばなかった図は消えます。選ぶまで、図はアカウントに保存しません。</p>
      <Editor diagram={other.diagram} given={given} readOnly />
      <div className="actions">
        <button type="button" onClick={() => onChoose('other')}>{account ? '上の図（ほかの端末）を使う' : '上の図（ログインする前）を使う'}</button>
        <button type="button" onClick={() => onChoose('mine')}>下の図（いま開いている図）を使う</button>
      </div>
    </section>
  );
}
