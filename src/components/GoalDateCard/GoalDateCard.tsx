import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import styles from './GoalDateCard.module.css';

export interface GoalDateCardProps {
  /** "Towards 75.0 kg". */
  title: string;
  /** How far, and roughly when. */
  lines: readonly string[];
  /** How to read the range. */
  note?: string;
  actionLabel: string;
  onAction: () => void;
  className?: string;
}

/** @design C63 GoalDateCard — the goal weight, how far there is to go and roughly when (Weight, Your plan). */
export function GoalDateCard({ title, lines, note, actionLabel, onAction, className }: GoalDateCardProps) {
  return (
    <Card radius="card" padding="14px 16px" className={className}>
      <h2 className={styles.title}>{title}</h2>
      {lines.map((line) => (
        <p key={line} className={styles.line}>
          {line}
        </p>
      ))}
      {note ? <p className={styles.note}>{note}</p> : null}
      <Button size="sm" variant="secondary" className={styles.action} onClick={onAction}>
        {actionLabel}
      </Button>
    </Card>
  );
}
