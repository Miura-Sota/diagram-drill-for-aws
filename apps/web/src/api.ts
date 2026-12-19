import type { Diagram, ScoreResult } from '@dojo/shared';

/** バックエンド（API Gateway）。未設定ならローカルのみで動く */
const API_URL = import.meta.env.VITE_API_URL as string | undefined;

export const apiEnabled = Boolean(API_URL);

export async function submitDiagram(problemId: string, diagram: Diagram, idToken: string): Promise<ScoreResult> {
  const res = await fetch(`${API_URL}/submissions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ problemId, diagram }),
  });
  if (!res.ok) throw new Error(`submit failed: ${res.status}`);
  return (await res.json()) as ScoreResult;
}
