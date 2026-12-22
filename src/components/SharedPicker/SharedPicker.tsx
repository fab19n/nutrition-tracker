import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { ChipGroup } from '@/components/ui/Chip';
import { fmtInt } from '@/domain/format';
import styles from './SharedPicker.module.css';

const USUAL_SPLITS: readonly number[] = [1, 2, 3, 4, 5, 6];

export interface SharedPickerProps {
  /** People who shared it, you included (1 = all yours); undefined when its dishes were split differently. */
  value: number | undefined;
  onChange: (people: number) => void;
  /** What is shared, for the chips' accessible name: "Steamed siakap", "this meal". */
  name: string;
  /** Collapsed text while it's all yours. */
  prompt?: string;
  /** Collapsed text once it's shared, before the number. */
  sharedText?: string;
  /** Which edge the chips open from. */
  align?: 'start' | 'end';
}

/** "Shared? ▾": expands to Just me / 2 / 3 / 4 … people and collapses after a pick, as FinishedPicker does. */
export function SharedPicker({ value, onChange, name, prompt = 'Shared?', sharedText = 'Shared by', align = 'start' }: SharedPickerProps) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const options = value === undefined || USUAL_SPLITS.includes(value) ? USUAL_SPLITS : [...USUAL_SPLITS, value];
  const shared = value !== undefined && value > 1;

  return (
    <div className={[styles.picker, align === 'end' ? styles.end : ''].filter(Boolean).join(' ')}>
      <button
        type="button"
        className={[styles.toggle, shared ? styles.chosen : ''].filter(Boolean).join(' ')}
        aria-expanded={expanded}
        aria-controls={panelId}
        aria-label={shared ? `${name}, shared by ${fmtInt(value)}` : `${name}: ${prompt}`}
        onClick={() => setExpanded((e) => !e)}
      >
        {shared ? `${sharedText} ${fmtInt(value)}` : prompt}
        <ChevronDown size={16} strokeWidth={2} aria-hidden="true" className={[styles.chevron, expanded ? styles.open : ''].filter(Boolean).join(' ')} />
      </button>
      <div id={panelId} hidden={!expanded} className={styles.panel}>
        <ChipGroup
          kind="portion"
          label={`How many people shared ${name}, you included?`}
          options={options}
          selectedIndex={value === undefined ? -1 : options.indexOf(value)}
          getLabel={(n) => (n === 1 ? 'Just me' : fmtInt(n))}
          onSelect={(i) => {
            const people = options[i];
            if (people !== undefined) onChange(people);
            setExpanded(false);
          }}
        />
      </div>
    </div>
  );
}
