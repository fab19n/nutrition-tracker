/**
 * Collecting ingredients (design/cook-a-meal-spec.md §3.2, §3.3, §5): Snap or Type it, each photo
 * as a row while it waits to be read, the ingredient rows and what they ask, the pot so far, and
 * "Done cooking". Nothing here waits for the AI: every other action works while photos are read.
 */
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useNavigate } from 'react-router';
import { ArrowRight, ChefHat, CloudOff, Info, Trash2 } from 'lucide-react';
import { PATHS } from '@/app/paths';
import { Banner } from '@/components/Banner/Banner';
import { ConfirmDialog } from '@/components/ConfirmDialog/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import {
  addPhoto,
  answerDuplicate,
  confirmRowWeight,
  createCook,
  editRow,
  movePhoto,
  moveRow,
  removePhoto,
  removeRow,
  retryPhoto,
  setRowGrams,
  setRowPackChoice,
  splitRow,
  type Undo,
} from '@/cook/actions';
import { kickCookQueue, useCookQueueState } from '@/cook/appQueue';
import { asksHowMuch, cookTotal, needsAmount, oilAnswerRow, type DuplicateAnswer } from '@/cook/ingredients';
import type { CookQueueState } from '@/cook/queue';
import { cookBlockers, isEmptyCook, oilAnswered, potPhotoOf } from '@/cook/state';
import type { CookDraft, CookIngredient, CookPhoto } from '@/cook/types';
import { useProfile } from '@/db/hooks';
import { fmtApprox, fmtInt, roundTo10 } from '@/domain/format';
import type { Id } from '@/domain/types';
import { useUiStore } from '@/state/ui';
import { useInFlight } from '@/screens/inFlight';
import { CaptureBar } from './CaptureBar';
import { CookRow, type RowSheetMode } from './CookRow';
import { blockerLines, countText, photoElementId, photoNumbers, queueNotice, rowElementId, type BlockerLine } from './cookModel';
import { NEW_DISH, PhotoMoveSheet, type DishTarget } from './MoveSheet';
import { PhotoRow } from './PhotoRow';
import { RowSheet } from './RowSheet';
import type { DishShare } from './SplitSheet';
import { SAVE_FAILED, TypeItSheet } from './TypeItSheet';
import styles from './Cook.module.css';

export const PHOTO_NOT_KEPT = "Couldn't keep that photo. Try again.";

/**
 * The one banner saying why photos aren't being read. The live region stays, so a change is read out.
 * After an outage the photo that met it has failed and says so on its own row, so "tries again by
 * itself" is only true, and only shown, while another photo is still waiting.
 */
function QueueBanner({ queue, waiting, onSettings }: { queue: CookQueueState; waiting: boolean; onSettings: () => void }) {
  const profile = useProfile();
  const blocked = queue.blocked === 'unreachable' && !waiting ? undefined : queue.blocked;
  const notice = blocked ? queueNotice(blocked, queue.retryAt, profile?.timeZone) : undefined;
  const action = notice?.action === 'settings' ? 'Open Settings' : notice?.action === 'retry' ? 'Try now' : undefined;
  return (
    <div className={notice ? styles.notice : undefined} role="status" aria-live="polite">
      {notice ? (
        <Banner
          tone="neutral"
          icon={queue.blocked === 'offline' ? <CloudOff size={16} strokeWidth={2} /> : <Info size={16} strokeWidth={2} />}
          {...(action ? { actionLabel: action, onPress: notice.action === 'settings' ? onSettings : () => kickCookQueue() } : {})}
        >
          <b>{notice.lead}</b> {notice.text}
        </Banner>
      ) : null}
    </div>
  );
}

function namesText(names: readonly string[]): string {
  const last = names[names.length - 1] ?? '';
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${last}` : last;
}

/** What happened to the photos, for screen readers: added, read (and what it gave), or failed. */
function usePhotoNews(photos: readonly CookPhoto[], rows: readonly CookIngredient[]): { news: string; added: Id | undefined } {
  const [state, setState] = useState<{ news: string; added: Id | undefined }>({ news: '', added: undefined });
  const seen = useRef<Map<Id, CookPhoto['status']> | null>(null);

  useEffect(() => {
    const numbers = photoNumbers(photos);
    const before = seen.current;
    seen.current = new Map(photos.map((photo) => [photo.id, photo.status]));
    // What was there on arrival isn't news.
    if (!before) return;
    const news: string[] = [];
    let added: Id | undefined;
    for (const photo of photos) {
      const number = numbers.get(photo.id);
      if (number === undefined) continue;
      const was = before.get(photo.id);
      if (was === undefined && photo.status !== 'done') {
        added = photo.id;
        news.push(`Photo ${number} added.`);
      } else if (was !== undefined && was !== photo.status) {
        if (photo.status === 'failed') news.push(`Photo ${number} couldn't be read.`);
        if (photo.status === 'done') {
          const names = rows.filter((row) => row.photoId === photo.id).map((row) => row.name);
          news.push(names.length > 0 ? `Photo ${number} read: added ${namesText(names)}.` : `Photo ${number} read.`);
        }
      }
    }
    if (news.length > 0) setState({ news: news.join(' '), added });
    // A photo's rows arrive in the same moment as its 'done'.
  }, [photos, rows]);

  return state;
}

/** For when the button just used is about to go but its row stays: the row takes the focus. */
function focusRow(elementId: string): void {
  document.getElementById(elementId)?.focus({ preventScroll: true });
}

/**
 * When you remove or move something away, the button you used goes with it. Once it has gone (and
 * no sheet is open), the focus moves to the list's heading rather than falling to the page.
 */
function useFocusRescue(present: readonly Id[], sheetOpen: boolean, heading: RefObject<HTMLHeadingElement | null>) {
  const leaving = useRef<Id | undefined>(undefined);
  useEffect(() => {
    const id = leaving.current;
    if (id === undefined || sheetOpen || present.includes(id)) return;
    leaving.current = undefined;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) heading.current?.focus({ preventScroll: true });
  });
  return (id: Id) => {
    leaving.current = id;
  };
}

type OpenSheet = { kind: 'row'; rowId: Id; mode: RowSheetMode } | { kind: 'movePhoto'; photoId: Id } | { kind: 'type'; photoId?: Id };

/** "Chicken curry, with 3 ingredients and 1 photo, will be deleted. This can't be undone." */
function discardText(name: string, rows: number, photos: number): string {
  const held = [rows > 0 ? countText(rows, 'ingredient') : null, photos > 0 ? countText(photos, 'photo') : null].filter(Boolean);
  return `${name}${held.length > 0 ? `, with ${held.join(' and ')},` : ''} will be deleted. This can't be undone.`;
}

export interface CollectStepProps {
  cook: CookDraft;
  photos: CookPhoto[];
  /** The other dishes being cooked, in tab order. */
  otherCooks: CookDraft[];
  /** "Done cooking" with nothing left to settle. */
  onDone: () => void;
  /** Back to a pot photo already taken. */
  onSeeServings: () => void;
  /** Discard, once confirmed. */
  onDiscard: () => void;
}

export function CollectStep({ cook, photos, otherCooks, onDone, onSeeServings, onDiscard }: CollectStepProps) {
  const navigate = useNavigate();
  const showToast = useUiStore((s) => s.showToast);
  const queue = useCookQueueState();
  const inFlight = useInFlight();
  const [sheet, setSheet] = useState<OpenSheet | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /** "Done cooking" was tapped with something left: say what, until the next visit. */
  const [asked, setAsked] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const leftRef = useRef<HTMLElement>(null);
  const leftTitleId = useId();

  const rows = cook.ingredients;
  const numbers = photoNumbers(photos);
  const unread = photos.filter((photo) => photo.kind === 'ingredient' && photo.status !== 'done');
  const blockers = cookBlockers(cook, photos);
  const aiBlocked = queue.blocked !== undefined;
  const left = blockerLines(blockers, rows, aiBlocked);
  const needing = rows.filter(needsAmount).length;
  const total = cookTotal(cook).kcal;
  const oil = oilAnswerRow(cook);
  const showPot = potPhotoOf(photos) !== undefined && blockers.length === 0 && oilAnswered(cook);

  const { news, added } = usePhotoNews(photos, rows);
  const goingAway = useFocusRescue([...rows.map((row) => row.id), ...unread.map((photo) => photo.id)], sheet !== null, heading);

  // A new photo's row is brought into view: it's where its ingredients will appear.
  useEffect(() => {
    if (added !== undefined) document.getElementById(photoElementId(added))?.scrollIntoView?.({ block: 'nearest' });
  }, [added]);

  useEffect(() => {
    if (asked === 0) return;
    leftRef.current?.focus({ preventScroll: true });
    leftRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [asked]);

  const closeSheet = () => setSheet(null);

  /** A write that fails (a full phone) says so instead of failing silently. */
  const attempt = (work: () => Promise<unknown>) => {
    void work().catch(() => showToast(SAVE_FAILED));
  };

  const toastWithUndo = (message: string, undo: Undo | undefined) => {
    if (undo) showToast(message, () => attempt(undo));
  };

  const snap = (cookId: Id, file: File) => {
    // Not awaited: the next photo can be taken while this one is shrunk and read.
    void addPhoto(cookId, file, 'ingredient').then(
      (id) => {
        if (id === undefined) showToast("That dish has gone, so the photo wasn't added.");
      },
      () => showToast(PHOTO_NOT_KEPT),
    );
  };

  const remove = (row: CookIngredient) => {
    goingAway(row.id);
    closeSheet();
    attempt(async () => toastWithUndo(`Removed ${row.name}`, await removeRow(cook.id, row.id)));
  };

  const duplicate = (row: CookIngredient, answer: DuplicateAnswer) => {
    if (answer === 'same') goingAway(row.id);
    else focusRow(rowElementId(row.id));
    attempt(async () => {
      const undo = await answerDuplicate(cook.id, row.id, answer);
      if (answer === 'same') toastWithUndo(`Counted once. Removed ${row.name}`, undo);
    });
  };

  /** The dish a target means, made now when it's a new one. */
  const dishFor = async (target: DishTarget): Promise<{ id: Id; name: string } | undefined> =>
    target === NEW_DISH ? createCook() : otherCooks.find((other) => other.id === target);

  const move = (row: CookIngredient, target: DishTarget) => {
    goingAway(row.id);
    closeSheet();
    attempt(() =>
      inFlight.run('move', async () => {
        const to = await dishFor(target);
        if (!to) return;
        toastWithUndo(`Moved ${row.name} to ${to.name}`, await moveRow(cook.id, row.id, to.id));
      }),
    );
  };

  const split = (row: CookIngredient, shares: DishShare[]) => {
    goingAway(row.id);
    attempt(() =>
      inFlight.run('split', async () => {
        const resolved: { cookId: Id; share: number }[] = [];
        for (const part of shares) {
          const cookId = part.target === cook.id ? cook.id : (await dishFor(part.target))?.id;
          if (cookId === undefined) return;
          resolved.push({ cookId, share: part.share });
        }
        const undo = await splitRow(cook.id, row.id, resolved);
        closeSheet();
        toastWithUndo(`Split ${row.name} between ${fmtInt(resolved.length)} dishes`, undo);
      }),
    );
  };

  const movingPhoto = sheet?.kind === 'movePhoto' ? unread.find((photo) => photo.id === sheet.photoId) : undefined;

  const sendPhoto = (photo: CookPhoto, target: DishTarget) => {
    const number = numbers.get(photo.id);
    goingAway(photo.id);
    closeSheet();
    attempt(() =>
      inFlight.run('move', async () => {
        const to = await dishFor(target);
        if (!to) return;
        if (!(await movePhoto(photo.id, to.id))) {
          showToast('That photo has already been read or removed.');
          return;
        }
        // A read takes seconds, so it can finish while Undo is still showing: then say it didn't undo.
        const back = async () => {
          if (await movePhoto(photo.id, cook.id)) return;
          showToast(`Couldn't undo: photo ${number} has been read or removed. In ${to.name}, use Move to… on its ingredients.`);
        };
        showToast(`Moved photo ${number} to ${to.name}`, () => attempt(back));
      }),
    );
  };

  const done = () => {
    if (blockers.length === 0) onDone();
    else setAsked((n) => n + 1);
  };

  const jumpTo = (line: BlockerLine) => {
    const element = line.target ? document.getElementById(line.target) : null;
    element?.focus({ preventScroll: true });
    element?.scrollIntoView?.({ block: 'center' });
  };

  const sheetRow = sheet?.kind === 'row' ? rows.find((row) => row.id === sheet.rowId) : undefined;
  const nothingYet = rows.length === 0 && unread.length === 0;
  const totalNotes = [
    needing > 0 ? `${countText(needing, 'ingredient')} ${needing === 1 ? 'needs' : 'need'} an amount and ${needing === 1 ? 'counts' : 'count'} as 0.` : null,
    unread.length > 0 ? `${countText(unread.length, 'photo')} ${unread.length === 1 ? "isn't" : "aren't"} counted yet.` : null,
    oil ? `Includes ${oil.amount} of oil from your last check, about ${fmtInt(roundTo10(oil.macros.kcal))} kcal.` : null,
  ].filter((note): note is string => note !== null);

  return (
    <>
      <p className="sr-only" aria-live="polite">
        {news}
      </p>
      <QueueBanner
        queue={queue}
        waiting={unread.some((photo) => photo.status !== 'failed')}
        onSettings={() => navigate(PATHS.settings)}
      />

      {cook.fromRecipePotId ? <p className={styles.fromRecipe}>Cooking this recipe again. Change what's different.</p> : null}

      <h2 ref={heading} tabIndex={-1} className={['t-section', styles.heading].join(' ')}>
        Ingredients
      </h2>
      {nothingYet ? (
        <Card radius="card" padding="14px 16px" dashed className={styles.empty}>
          Snap each raw ingredient as you add it. One photo can hold more than one. Or tap Type it.
        </Card>
      ) : (
        <ul className={styles.rows}>
          {rows.map((row) => (
            <CookRow
              key={row.id}
              row={row}
              rows={rows}
              onOpen={(mode) => setSheet({ kind: 'row', rowId: row.id, mode })}
              onPackChoice={(choice) => attempt(() => setRowPackChoice(cook.id, row.id, choice))}
              onDuplicate={(answer) => duplicate(row, answer)}
            />
          ))}
          {unread.map((photo) => (
            <PhotoRow
              key={photo.id}
              photo={photo}
              number={numbers.get(photo.id) ?? 0}
              aiBlocked={aiBlocked}
              onRetry={() => {
                focusRow(photoElementId(photo.id));
                attempt(() => retryPhoto(photo.id));
              }}
              onType={() => {
                goingAway(photo.id);
                setSheet({ kind: 'type', photoId: photo.id });
              }}
              onMove={() => setSheet({ kind: 'movePhoto', photoId: photo.id })}
              onRemove={() => {
                goingAway(photo.id);
                attempt(() => removePhoto(photo.id));
              }}
            />
          ))}
        </ul>
      )}

      {nothingYet ? null : (
        <Card radius="card" padding="14px 16px" className={styles.total}>
          <div className={styles.totalRow}>
            <span className={styles.totalLabel}>Whole pot so far</span>
            <output className={['t-metric', styles.totalValue].join(' ')} aria-live="polite">
              {fmtApprox(roundTo10(total))} kcal
            </output>
          </div>
          {totalNotes.map((note) => (
            <p key={note} className={styles.totalNote}>
              {note}
            </p>
          ))}
        </Card>
      )}

      {asked > 0 ? (
        <section ref={leftRef} tabIndex={-1} className={styles.left} aria-labelledby={leftTitleId}>
          <h2 id={leftTitleId} className={styles.leftTitle}>
            {left.length > 0 ? 'Before you finish' : 'All set. Tap Done cooking.'}
          </h2>
          {left.length > 0 ? (
            <ul className={styles.leftList} aria-live="polite">
              {left.map((line) => (
                <li key={line.key}>
                  {line.target ? (
                    <button type="button" className={styles.leftItem} onClick={() => jumpTo(line)}>
                      <span>{line.text}</span>
                      <ArrowRight size={16} strokeWidth={2} aria-hidden="true" />
                    </button>
                  ) : (
                    <p className={styles.leftItem}>{line.text}</p>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <div className={styles.actions}>
        {showPot ? (
          <Button variant="secondary" size="md" onClick={onSeeServings}>
            Back to your pot photo
          </Button>
        ) : null}
        <Button variant="secondary" size="md" icon={<ChefHat size={20} strokeWidth={2} />} onClick={done}>
          Done cooking
        </Button>
        {isEmptyCook(cook, photos.length) ? null : (
          <Button variant="ghost" size="md" className={styles.discard} icon={<Trash2 size={18} strokeWidth={2} />} onClick={() => setConfirmDiscard(true)}>
            Discard dish
          </Button>
        )}
      </div>

      <CaptureBar cookId={cook.id} dishName={cook.name} onPhoto={snap} onType={() => setSheet({ kind: 'type' })} />

      <RowSheet
        row={sheetRow}
        mode={sheet?.kind === 'row' ? sheet.mode : 'menu'}
        cook={cook}
        targets={otherCooks}
        busy={inFlight.busy('split')}
        onMode={(mode) => setSheet((open) => (open?.kind === 'row' ? { ...open, mode } : open))}
        onClose={closeSheet}
        onWeight={(row, grams) => {
          closeSheet();
          attempt(async () => {
            await setRowGrams(cook.id, row.id, grams);
            // "Enter grams" goes once it's answered, unless the row still asks about its pack.
            if (needsAmount(row) && !asksHowMuch(row)) focusRow(rowElementId(row.id));
          });
        }}
        onPackChoice={(row, choice) => {
          closeSheet();
          attempt(() => setRowPackChoice(cook.id, row.id, choice));
        }}
        onConfirm={(row) => {
          closeSheet();
          attempt(async () => {
            await confirmRowWeight(cook.id, row.id);
            focusRow(rowElementId(row.id));
          });
        }}
        onEdit={(row, edit) => {
          closeSheet();
          const changed = edit.name !== row.name || edit.amount !== row.amount || edit.kcal !== undefined;
          attempt(async () => {
            const undo = await editRow(cook.id, row.id, edit);
            if (changed) toastWithUndo(`Changed ${edit.name || row.name}`, undo);
          });
        }}
        onMove={move}
        onSplit={split}
        onRemove={remove}
      />
      <PhotoMoveSheet
        number={movingPhoto ? numbers.get(movingPhoto.id) : undefined}
        targets={otherCooks}
        onPick={(target) => {
          if (movingPhoto) sendPhoto(movingPhoto, target);
        }}
        onClose={closeSheet}
      />
      <TypeItSheet
        open={sheet?.kind === 'type'}
        cookId={cook.id}
        title={sheet?.kind === 'type' && sheet.photoId ? 'Type it instead' : 'Type it'}
        replacePhotoId={sheet?.kind === 'type' ? sheet.photoId : undefined}
        onClose={closeSheet}
      />

      <ConfirmDialog
        open={confirmDiscard}
        title="Discard this dish?"
        body={discardText(cook.name, rows.length, photos.length)}
        confirmLabel="Discard"
        destructive
        onConfirm={() => {
          setConfirmDiscard(false);
          onDiscard();
        }}
        onCancel={() => setConfirmDiscard(false)}
      />
    </>
  );
}
