import { useEffect, useId, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent } from 'react';
import { ChevronLeft, Pencil, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { MAX_ROW_NAME } from '@/cook/ingredients';
import styles from './Cook.module.css';

export interface CookHeaderProps {
  /** The dish's name. */
  title: string;
  onBack: () => void;
  backLabel: string;
  /** Set when the name can be changed. A blank name goes back to "New dish". */
  onRename?: (name: string) => void;
  /** Nobody has named the dish yet: the field starts empty. */
  unnamed?: boolean;
}

/** The sub-screen header (back and title, as SubScreenHeader) with a dish name you can change. */
export function CookHeader({ title, onBack, backLabel, onRename, unnamed = false }: CookHeaderProps) {
  const [editing, setEditing] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (editing || !returnFocus.current) return;
    returnFocus.current = false;
    renameButton.current?.focus();
  }, [editing]);

  return (
    <header className={styles.header}>
      <button type="button" className={styles.back} aria-label={backLabel} onClick={onBack}>
        <ChevronLeft size={20} strokeWidth={2} aria-hidden="true" />
      </button>
      {editing && onRename ? (
        <>
          <h1 className="sr-only">{title}</h1>
          <NameForm
            initial={unnamed ? '' : title}
            onDone={(name, byKey) => {
              returnFocus.current = byKey;
              setEditing(false);
              if (name !== undefined) onRename(name);
            }}
          />
        </>
      ) : (
        <>
          <h1 className={['t-subtitle', styles.title].join(' ')}>{title}</h1>
          {onRename ? (
            <button ref={renameButton} type="button" className={styles.iconButton} aria-label="Rename dish" onClick={() => setEditing(true)}>
              <Pencil size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </>
      )}
    </header>
  );
}

interface NameFormProps {
  initial: string;
  /** `name` is undefined when nothing changed. `byKey`: done from the form, so focus goes back. */
  onDone: (name: string | undefined, byKey: boolean) => void;
}

/** Saved by Save, Enter, or tapping elsewhere; Escape and Cancel leave the name alone. */
function NameForm({ initial, onDone }: NameFormProps) {
  const id = useId();
  // What the field opened with. `initial` moves on if the dish is named while it's open.
  const [opened] = useState(initial);
  const [text, setText] = useState(opened);
  const done = useRef(false);

  const finish = (save: boolean, byKey: boolean) => {
    if (done.current) return;
    done.current = true;
    // Untouched, it changes nothing: a name the AI gave meanwhile stays.
    onDone(save && text.trim() !== opened.trim() ? text : undefined, byKey);
  };

  return (
    <form
      className={styles.nameForm}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        finish(true, true);
      }}
      onBlur={(e: FocusEvent<HTMLFormElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget)) finish(true, false);
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        finish(false, true);
      }}
    >
      <label htmlFor={id} className="sr-only">
        Dish name
      </label>
      <input
        id={id}
        className={styles.input}
        value={text}
        placeholder="Chicken curry"
        autoComplete="off"
        enterKeyHint="done"
        maxLength={MAX_ROW_NAME}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setText(e.target.value)}
      />
      <Button type="submit" size="pill" className={styles.nameSave}>
        Save
      </Button>
      <button
        type="button"
        className={styles.iconButton}
        aria-label="Cancel renaming"
        // Keeps the focus in the field, so the tap doesn't count as leaving it.
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => finish(false, true)}
      >
        <X size={20} strokeWidth={2} aria-hidden="true" />
      </button>
    </form>
  );
}
