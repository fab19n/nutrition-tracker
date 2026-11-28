import { CookingPot, Plus } from 'lucide-react';
import { BottomSheet, SheetTitle } from '@/components/BottomSheet/BottomSheet';
import type { CookDraft } from '@/cook/types';
import type { Id } from '@/domain/types';
import { ingredientCountText } from './cookModel';
import styles from './Cook.module.css';

/** Another dish being cooked, or one that doesn't exist yet. */
export const NEW_DISH = 'new';
export type DishTarget = Id | typeof NEW_DISH;

export interface MoveChoicesProps {
  /** The other dishes being cooked. */
  targets: readonly CookDraft[];
  onPick: (target: DishTarget) => void;
}

/** "Move to…": one big button per other dish, plus a new one. */
export function MoveChoices({ targets, onPick }: MoveChoicesProps) {
  return (
    <ul className={styles.menu}>
      {targets.map((cook) => (
        <li key={cook.id}>
          <button type="button" className={styles.menuButton} onClick={() => onPick(cook.id)}>
            <CookingPot size={20} strokeWidth={2} aria-hidden="true" />
            <span className={styles.menuText}>
              <span>{cook.name}</span> <span className={styles.menuDetail}>{ingredientCountText(cook.ingredients.length)}</span>
            </span>
          </button>
        </li>
      ))}
      <li>
        <button type="button" className={styles.menuButton} onClick={() => onPick(NEW_DISH)}>
          <Plus size={20} strokeWidth={2} aria-hidden="true" />
          <span className={styles.menuText}>A new dish</span>
        </button>
      </li>
    </ul>
  );
}

export interface PhotoMoveSheetProps extends MoveChoicesProps {
  /** The photo being moved ("Photo 2"); undefined closes the sheet. */
  number: number | undefined;
  onClose: () => void;
}

/** "Move to…" for a photo that hasn't been read: whatever is read from it arrives in that dish. */
export function PhotoMoveSheet({ number, targets, onPick, onClose }: PhotoMoveSheetProps) {
  return (
    <BottomSheet open={number !== undefined} onClose={onClose} title="Move photo to…">
      <SheetTitle>Move photo {number} to…</SheetTitle>
      <div className={styles.sheetBody}>
        <p className={styles.sheetLead}>What's read from it goes into that dish.</p>
        <MoveChoices targets={targets} onPick={onPick} />
      </div>
    </BottomSheet>
  );
}
