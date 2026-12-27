import { useRef, useState } from 'react';
import type { Diagram, GivenNode } from '@dojo/shared';
import { canSave, savePicture } from './picture';

/** 描いた図を画像にして保存するボタン。失敗したときだけ、ボタンの並びの下に知らせる */
export function SavePicture({ diagram, title, given }: { diagram: Diagram; title: string; given?: GivenNode[] }) {
  const [failed, setFailed] = useState(false);
  // iPhone の共有の画面が開いている間に、もう一度始めない
  const busy = useRef(false);
  const save = async () => {
    if (busy.current) return;
    busy.current = true;
    setFailed(false);
    try {
      await savePicture(diagram, title, given);
    } catch (e) {
      console.error(e);
      setFailed(true);
    } finally {
      busy.current = false;
    }
  };
  return (
    <>
      <button onClick={save} disabled={!canSave(diagram)}>画像で保存</button>
      {failed && <p className="error small" role="alert">画像を保存できませんでした。もう一度お試しください</p>}
    </>
  );
}
