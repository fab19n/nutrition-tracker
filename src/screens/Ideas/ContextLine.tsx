import type { ReactNode } from 'react';
import { SLOT_LABEL } from '@/components/SlotPicker/slots';
import type { MealIdeasView } from '@/db/insightsData';
import { fmtGrams, fmtInt, fmtTime } from '@/domain/format';
import styles from './IdeasScreen.module.css';

export interface ContextLineProps {
  ideas: MealIdeasView;
  /** Also say what kind of ideas are below ("light options that fit"). Off where the list isn't ours. */
  hint?: boolean;
}

/** "570 kcal and ~68g protein left · window closes 10:40pm", per state. */
export function ContextLine({ ideas, hint = true }: ContextLineProps) {
  const parts: ReactNode[] = [];
  const left = ideas.leftTodayKcal;
  const protein = ideas.proteinLeftG !== null && ideas.proteinLeftG > 0 ? ` and ~${fmtGrams(ideas.proteinLeftG)} protein` : '';
  if (hint && ideas.mode === 'over') {
    const when = ideas.slot === 'dinner' || ideas.slot === 'supper' ? 'tonight' : `for ${SLOT_LABEL[ideas.slot].toLowerCase()}`;
    parts.push(<b key="main" className={styles.strong}>{`Lightest options ${when}`}</b>);
  } else if (ideas.mode === 'noBudget' || left === null) {
    parts.push(
      <span key="main">
        <b className={styles.strong}>Budget off today</b>
        {protein ? `,${protein} left` : ''}
      </span>,
    );
  } else if (left < 0) {
    parts.push(<b key="main" className={styles.strong}>{`${fmtInt(-left)} kcal over today`}</b>);
  } else {
    parts.push(
      <span key="main">
        <b className={styles.strong}>{fmtInt(left)} kcal</b>
        {`${protein} left`}
      </span>,
    );
    if (hint && ideas.mode === 'little') parts.push(<span key="light">light options that fit</span>);
  }
  if (ideas.windowClosesAt) {
    parts.push(
      <span key="window">
        {ideas.windowClosed ? 'window closed at ' : 'window closes '}
        {fmtTime(ideas.windowClosesAt, ideas.tz)}
      </span>,
    );
  }
  return (
    <p className={styles.context}>
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 ? ' · ' : null}
          {part}
        </span>
      ))}
    </p>
  );
}
