import type { GoalEditorValue } from '@/components/GoalEditorFields/GoalEditorFields';
import type { GoalDetail } from '@/db/goals';
import { paceOf } from '@/domain/targets';

/** Router state for "Add a goal weight" (Weight, Your plan): S42 opens at its end weight. */
export const END_WEIGHT_STATE = { atEndWeight: true } as const;

/** Whether S42 was opened to set the end weight, and this goal can have one (a hold can't, and an end date stays). */
export function opensEndWeight(state: unknown, detail: Pick<GoalDetail, 'goal' | 'version' | 'pending'>): boolean {
  if (typeof state !== 'object' || state === null || !('atEndWeight' in state) || state.atEndWeight !== true) return false;
  const pace = paceOf(detail.goal, detail.pending ?? detail.version);
  return detail.goal.template !== 'pause' && pace !== 0 && detail.goal.endCondition?.date === undefined;
}

/** The form with "At a weight" picked. */
export function withWeightEnd(form: GoalEditorValue): GoalEditorValue {
  return { ...form, end: { ...form.end, kind: 'weight' } };
}
