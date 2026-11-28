import { Plus } from 'lucide-react';
import type { CookDraft } from '@/cook/types';
import { useProfile, useToday } from '@/db/hooks';
import { todayFor } from '@/db/selectors';
import type { Id } from '@/domain/types';
import { ingredientCountText, startedText } from './cookModel';
import styles from './Cook.module.css';

export interface CookTabsProps {
  /** The dishes being cooked, the current one included, in the order to show them. */
  cooks: readonly CookDraft[];
  currentId: Id;
  onSelect: (cookId: Id) => void;
  onNew: () => void;
}

/**
 * One tab per dish, plus "+ New dish". Each is its own address, so they're buttons in a
 * navigation list (aria-current marks this one) and not an ARIA tab set.
 */
export function CookTabs({ cooks, currentId, onSelect, onNew }: CookTabsProps) {
  const profile = useProfile();
  const today = useToday();

  return (
    <nav aria-label="Dishes you're cooking">
      <ul className={styles.tabs}>
        {cooks.map((cook) => {
          const current = cook.id === currentId;
          const started = startedText(todayFor(profile, new Date(cook.startedAt)), today);
          return (
            <li key={cook.id}>
              <button
                type="button"
                className={[styles.tab, current ? styles.tabCurrent : ''].filter(Boolean).join(' ')}
                aria-current={current ? 'page' : undefined}
                onClick={() => {
                  if (!current) onSelect(cook.id);
                }}
              >
                <span className={styles.tabName}>{cook.name}</span>{' '}
                <span className={styles.tabDetail}>
                  {ingredientCountText(cook.ingredients.length)}
                  {started ? ` · ${started}` : ''}
                </span>
              </button>
            </li>
          );
        })}
        <li>
          <button type="button" className={[styles.tab, styles.newTab].join(' ')} aria-label="Start a new dish" onClick={onNew}>
            <Plus size={18} strokeWidth={2} aria-hidden="true" />
            New dish
          </button>
        </li>
      </ul>
    </nav>
  );
}
