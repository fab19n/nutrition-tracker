import { useId } from 'react';
import { Button } from '@/components/ui/Button';
import styles from './MenuDishRow.module.css';

export interface MenuDishRowProps {
  /** The dish as printed: "Nasi goreng kampung". */
  name: string;
  /** Pre-formatted: "~650 kcal". */
  kcalLabel: string;
  /** "likely 520–780". Left out when the menu prints the calories. */
  rangeLabel?: string;
  /** "RM 12.00 · 24g protein", "RM 28.00 to share · numbers for one person". */
  detail?: string;
  /** Left out when there's no budget to fit in. */
  fit?: 'fits' | 'tightFit';
  onLog: () => void;
}

/**
 * @design C64 MenuDishRow — one dish on a menu: name, fit badge, ~kcal with its likely range, price and
 * protein, Log this. A list item: use inside a list. States: fits · tight fit · no budget.
 */
export function MenuDishRow({ name, kcalLabel, rangeLabel, detail, fit, onLog }: MenuDishRowProps) {
  const headingId = useId();
  return (
    <li className={styles.row} aria-labelledby={headingId}>
      <div className={styles.header}>
        <h3 id={headingId} className={styles.name}>
          {name}
        </h3>
        {fit ? <span className={[styles.fit, fit === 'fits' ? styles.fits : styles.tight].join(' ')}>{fit === 'fits' ? 'Fits' : 'Tight fit'}</span> : null}
      </div>
      <div className={styles.footer}>
        <div className={styles.numbers}>
          <p className={styles.kcal}>
            <b>{kcalLabel}</b>
            {rangeLabel ? <span className={styles.muted}> · {rangeLabel}</span> : null}
          </p>
          {detail ? <p className={styles.detail}>{detail}</p> : null}
        </div>
        <Button size="sm" className={styles.log} onClick={onLog} aria-label={`Log this: ${name}`}>
          Log this
        </Button>
      </div>
    </li>
  );
}
