import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { canCheck, CUSTOM_CHECKS, CUSTOM_LIMITS, parseCustomProblem, SERVICES, splitRequirements, type CustomProblem } from '@dojo/shared';
import { CUSTOM_MAX, deleteCustomProblem, loadCustomProblems, newCustomId, saveCustomProblem } from '../customProblems';
import { serviceIcon } from '../serviceIcons';

type Errors = Partial<Record<'title' | 'requirements' | 'checks' | 'save', string>>;

const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

/** 自分のお題を作る・直す画面。problem があれば直す */
export function CustomProblemForm({ problem }: { problem?: CustomProblem }) {
  const [title, setTitle] = useState(problem?.title ?? '');
  const [scenario, setScenario] = useState(problem?.scenario ?? '');
  const [requirements, setRequirements] = useState(problem?.requirements.join('\n') ?? '');
  const [palette, setPalette] = useState<string[]>(problem?.palette ?? ['user']);
  const [checks, setChecks] = useState<string[]>(problem?.checks ?? []);
  const [errors, setErrors] = useState<Errors>({});
  const formRef = useRef<HTMLFormElement>(null);

  // サービスを外すと満たせなくなる項目は、選んだことを覚えたまま隠す（戻したときに選び直さなくて済む）
  const groups = CUSTOM_CHECKS.map((g) => ({ ...g, checks: g.checks.filter((c) => canCheck(c.rule, palette)) })).filter((g) => g.checks.length > 0);
  const chosen = groups.flatMap((g) => g.checks).filter((c) => checks.includes(c.id)).length;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const lines = splitRequirements(requirements);
    const found: Errors = {};
    if (!title.trim()) found.title = '題名を入れてください';
    if (lines.length === 0) found.requirements = '要件を1つ以上入れてください';
    else if (lines.length > CUSTOM_LIMITS.requirements) found.requirements = `要件は${CUSTOM_LIMITS.requirements}個までです（いま${lines.length}個）`;
    if (chosen === 0) found.checks = '採点する項目を1つ以上選んでください';
    const next = parseCustomProblem({ id: problem?.id ?? newCustomId(), title, scenario, requirements: lines, palette, checks });
    if (Object.keys(found).length === 0) {
      if (next && saveCustomProblem(next)) {
        location.hash = `#/my/${next.id}`;
        return;
      }
      found.save =
        !problem && loadCustomProblems().length >= CUSTOM_MAX
          ? `自分のお題は${CUSTOM_MAX}問までです。使わないお題を消してから保存してください`
          : 'お題を保存できませんでした。ブラウザの空き容量が足りないか、保存が止められています';
    }
    setErrors(found);
    // 直す場所が画面の外にあると気づけないので、最初の間違いまで動かす
    requestAnimationFrame(() => formRef.current?.querySelector('.error')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  };

  const remove = () => {
    if (!problem || !confirm('このお題を消しますか？描いた図も消え、元に戻せません。')) return;
    if (deleteCustomProblem(problem.id)) location.hash = '#/';
    else setErrors({ save: 'お題を消せませんでした' });
  };

  return (
    <main className="list">
      <div className="list-head">
        <h1>{problem ? 'お題を直す' : '自分でお題を作る'}</h1>
        <p className="muted">書いた要件で構成図を描き、選んだ項目で採点します。お題はこのブラウザの中だけに保存され、ほかの人には見えません。</p>
      </div>
      <form className="custom-form" onSubmit={submit} ref={formRef} noValidate>
        <Field label="題名" error={errors.title}>
          {(p) => <input {...p} type="text" maxLength={CUSTOM_LIMITS.title} value={title} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <Field label="どんなシステムか（書かなくてもよい）" error={undefined}>
          {(p) => <textarea {...p} rows={3} maxLength={CUSTOM_LIMITS.scenario} value={scenario} onChange={(e) => setScenario(e.target.value)} />}
        </Field>
        <Field label="要件" note={`1行に1つ、${CUSTOM_LIMITS.requirements}個まで。例: 1台が故障しても止まらないようにしたい`} error={errors.requirements}>
          {(p) => <textarea {...p} rows={5} maxLength={CUSTOM_LIMITS.requirementsText} value={requirements} onChange={(e) => setRequirements(e.target.value)} />}
        </Field>

        <fieldset>
          <legend>使うサービス（{palette.length}）</legend>
          <p className="muted small">図を描くときに並びます。使わないサービスを混ぜると、選ぶ練習になります。</p>
          <div className="service-options">
            {SERVICES.map((s) => (
              <label key={s.id} className="option">
                <input type="checkbox" checked={palette.includes(s.id)} onChange={() => setPalette(toggled(palette, s.id))} />
                <img src={serviceIcon(s.id)} alt="" width={24} height={24} />
                {s.category === 'client' ? s.name : s.short}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>採点する項目（{chosen}）</legend>
          <p className="muted small">選んだサービスで確かめられる項目です。サービスを足すと増えます。</p>
          {groups.length === 0 && <p>まだありません。サービスを2つ以上選ぶと出てきます。</p>}
          {groups.map((g) => (
            <div key={g.group} className="check-group">
              <h3>{g.group}</h3>
              {g.checks.map((c) => (
                <label key={c.id} className="option">
                  <input type="checkbox" checked={checks.includes(c.id)} onChange={() => setChecks(toggled(checks, c.id))} />
                  {c.label}
                </label>
              ))}
            </div>
          ))}
          {errors.checks && <p className="error small" role="alert">{errors.checks}</p>}
        </fieldset>

        {errors.save && <p className="error small" role="alert">{errors.save}</p>}
        <div className="actions">
          <button className="primary" type="submit">{problem ? '保存して描く' : '作って描く'}</button>
          <a className="button" href={problem ? `#/my/${problem.id}` : '#/'}>やめる</a>
          {problem && <button className="danger" type="button" onClick={remove}>お題を消す</button>}
        </div>
      </form>
    </main>
  );
}

type FieldProps = { id: string; className: string; 'aria-invalid': boolean; 'aria-describedby': string | undefined };

function Field({ label, note, error, children }: { label: string; note?: string; error: string | undefined; children: (p: FieldProps) => ReactNode }) {
  const id = useId();
  const describedBy = [note && `${id}-note`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {note && <p id={`${id}-note`} className="muted small">{note}</p>}
      {children({ id, className: 'text', 'aria-invalid': Boolean(error), 'aria-describedby': describedBy })}
      {error && <p id={`${id}-error`} className="error small" role="alert">{error}</p>}
    </div>
  );
}
