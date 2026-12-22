import { useId } from 'react';
import { Button } from '@/components/ui/Button';
import styles from './CompareCard.module.css';

export interface CompareNumbers {
  /** Pre-formatted: "~430 kcal". */
  kcalLabel: string;
  /** "likely 340–520". */
  rangeLabel: string;
  /** "38g protein · 12g carbs · 20g fat". */
  macrosLabel?: string;
  /** "After this: 140 kcal left today". Left out when there's no budget. */
  afterLabel?: string;
  /** Left out when there's no budget to fit in. */
  fit?: 'fits' | 'tightFit';
}

export interface CompareCardProps {
  /** The meal as typed: "Grilled salmon". */
  name: string;
  /** What it was read as, when that says more than the name. */
  detail?: string;
  /** Undefined while estimating, and when it couldn't be estimated (then `note` says why). */
  numbers?: CompareNumbers;
  /** Why there are no numbers. */
  note?: string;
  onLog?: () => void;
}

/**
 * @design C62 CompareCard — one meal in a comparison: name, fit badge, ~kcal with its likely range,
 * macros, what's left after it, Log this. States: estimating · fits · tight fit · no budget · not estimated.
 */
export function CompareCard({ name, detail, numbers, note, onLog }: CompareCardProps) {
  const headingId = useId();
  return (
    <article className={styles.card} aria-labelledby={headingId} aria-busy={!numbers && !note ? true : undefined}>
      <div className={styles.header}>
        <h3 id={headingId} className={styles.name}>
          {name}
        </h3>
        {numbers?.fit ? (
          <span className={[styles.fit, numbers.fit === 'fits' ? styles.fits : styles.tight].join(' ')}>{numbers.fit === 'fits' ? 'Fits' : 'Tight fit'}</span>
        ) : null}
      </div>
      {detail ? <p className={styles.detail}>{detail}</p> : null}
      {numbers ? (
        <>
          <p className={styles.numbers}>
            <b>{numbers.kcalLabel}</b>
            <span className={styles.muted}> · {numbers.rangeLabel}</span>
          </p>
          {numbers.macrosLabel ? <p className={styles.detail}>{numbers.macrosLabel}</p> : null}
          <div className={styles.footer}>
            <p className={styles.after}>{numbers.afterLabel}</p>
            {onLog ? (
              <Button size="sm" className={styles.log} onClick={onLog} aria-label={`Log this: ${name}`}>
                Log this
              </Button>
            ) : null}
          </div>
        </>
      ) : note ? (
        <p className={styles.detail}>{note}</p>
      ) : (
        <p className={styles.detail}>Estimating…</p>
      )}
    </article>
  );
}
