import { useId, useRef, useState, type FormEvent } from 'react';
import { BottomSheet, SheetTitle } from '@/components/BottomSheet/BottomSheet';
import { Button } from '@/components/ui/Button';
import { addTypedRows, typeInstead } from '@/cook/actions';
import { db } from '@/db/db';
import type { Id } from '@/domain/types';
import { parseRecipeLine, splitRecipeLines } from '@/estimate/recipe';
import { useUiStore } from '@/state/ui';
import { useInFlight } from '@/screens/inFlight';
import { TYPE_PLACEHOLDER, countText } from './cookModel';
import styles from './Cook.module.css';

export const NOTHING_READ = 'No ingredients found in that. Try one per line, like “1 tin santan”.';
export const SAVE_FAILED = "That didn't save. Try again.";
export const AMOUNT_NEEDED = 'Say how much went in, like “500 g potatoes” or “3 potatoes”.';

export interface TypeItSheetProps {
  open: boolean;
  cookId: Id;
  onClose: () => void;
  /** What the box starts with ("santan"). */
  initialText?: string;
  title?: string;
  /** "Type it instead": the typed rows replace this ingredient photo. */
  replacePhotoId?: Id;
  /**
   * Every line must say how much: a food seen in the pot photo starts as its name alone, and the
   * reader's usual portion (one potato for a potful) would pass for the amount used.
   */
  requireAmount?: boolean;
}

/** "Type it": ingredients as you'd text them, read by the offline reader. No AI, no waiting. */
export function TypeItSheet({ open, cookId, onClose, initialText = '', title = 'Type it', replacePhotoId, requireAmount }: TypeItSheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} title={title}>
      <SheetTitle>{title}</SheetTitle>
      <TypeForm
        key={`${cookId}:${replacePhotoId ?? ''}`}
        cookId={cookId}
        onClose={onClose}
        initialText={initialText}
        replacePhotoId={replacePhotoId}
        requireAmount={requireAmount === true}
      />
    </BottomSheet>
  );
}

interface TypeFormProps {
  cookId: Id;
  onClose: () => void;
  initialText: string;
  replacePhotoId: Id | undefined;
  requireAmount: boolean;
}

function TypeForm({ cookId, onClose, initialText, replacePhotoId, requireAmount }: TypeFormProps) {
  const id = useId();
  const showToast = useUiStore((s) => s.showToast);
  const inFlight = useInFlight();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(initialText);
  const [error, setError] = useState<string | null>(null);

  const fail = (message: string) => {
    setError(message);
    box.current?.focus();
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) {
      fail('Type at least one ingredient first.');
      return;
    }
    if (requireAmount && splitRecipeLines(text).some((line) => parseRecipeLine(line).quantity === undefined)) {
      fail(AMOUNT_NEEDED);
      return;
    }
    void inFlight.run('add', async () => {
      try {
        const rows = replacePhotoId ? await typeInstead(replacePhotoId, text) : await addTypedRows(cookId, text);
        const [first] = rows;
        if (first) {
          showToast(`Added ${rows.length === 1 ? first.name : countText(rows.length, 'ingredient')}`);
          onClose();
          return;
        }
        if (replacePhotoId) {
          // Read or removed while you typed: what you typed mustn't be counted on top of it.
          const photo = await db.cookPhotos.get(replacePhotoId);
          if (!photo || photo.status === 'done') {
            showToast('That photo has already been read or removed. Nothing was added.');
            onClose();
            return;
          }
        }
        fail(NOTHING_READ);
      } catch {
        fail(SAVE_FAILED);
      }
    });
  };

  const noteId = `${id}-note`;

  return (
    <form className={styles.sheetBody} onSubmit={add} noValidate>
      {replacePhotoId ? <p className={styles.sheetLead}>What you type replaces the photo.</p> : null}
      <div className={styles.field}>
        <label htmlFor={`${id}-text`} className={styles.fieldLabel}>
          Ingredients
        </label>
        <textarea
          ref={box}
          id={`${id}-text`}
          className={[styles.textarea, error ? styles.invalid : ''].filter(Boolean).join(' ')}
          value={text}
          rows={4}
          placeholder={TYPE_PLACEHOLDER}
          autoFocus
          aria-invalid={error ? true : undefined}
          aria-describedby={noteId}
          onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
        />
        {error ? (
          <p id={noteId} className={styles.error} role="alert">
            {error}
          </p>
        ) : (
          <p id={noteId} className={styles.hint}>
            {requireAmount ? AMOUNT_NEEDED : 'One a line, or with commas between. Weights help: 500 g ayam.'}
          </p>
        )}
      </div>
      <Button type="submit" disabled={inFlight.busy('add')}>
        Add
      </Button>
    </form>
  );
}
