import { PhotoThumb } from '@/components/PhotoThumb/PhotoThumb';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import type { CookPhoto } from '@/cook/types';
import { useBlobUrl } from '@/screens/Log/hooks';
import { PHOTO_ERROR_TEXT, photoElementId } from './cookModel';
import styles from './Cook.module.css';

export interface PhotoRowProps {
  /** An ingredient photo that hasn't given its rows yet. */
  photo: CookPhoto;
  /** "Photo 2": tells one row's buttons from another's. */
  number: number;
  /** Nothing can be read right now, so a waiting photo offers "Type it instead" too. */
  aiBlocked: boolean;
  onRetry: () => void;
  onType: () => void;
  onMove: () => void;
  onRemove: () => void;
}

function statusText(photo: CookPhoto): string {
  if (photo.status === 'failed') return "Couldn't read this photo";
  return photo.status === 'reading' ? 'Reading' : 'Waiting';
}

function detailText(photo: CookPhoto, aiBlocked: boolean): string {
  if (photo.status === 'failed') return PHOTO_ERROR_TEXT[photo.error ?? 'badResponse'];
  if (photo.status === 'reading') return 'You can carry on while it reads.';
  return aiBlocked ? "It's kept, and read when it can be." : "It's kept, and read in turn.";
}

/** A photo as soon as it's taken: Waiting or Reading, or what went wrong and what to do about it. */
export function PhotoRow({ photo, number, aiBlocked, onRetry, onType, onMove, onRemove }: PhotoRowProps) {
  const url = useBlobUrl(photo.thumb);
  const failed = photo.status === 'failed';
  const name = `photo ${number}`;

  // The visible words come first in each name, so voice control can say what it sees.
  const action = (label: string, onClick: () => void, variant: 'primary' | 'secondary' | 'ghost' = 'secondary') => (
    <Button variant={variant} size="md" aria-label={`${label}, ${name}`} onClick={onClick}>
      {label}
    </Button>
  );

  return (
    <li id={photoElementId(photo.id)} tabIndex={-1} aria-label={`Photo ${number}: ${statusText(photo)}`}>
      <Card radius="card" padding="12px 14px" ring={failed ? 'amber' : null}>
        <div className={styles.photoHead}>
          <PhotoThumb url={url} size={56} alt={`Photo ${number}`} className={photo.status === 'reading' ? styles.reading : undefined} />
          <div className={styles.photoText}>
            <p className={styles.photoStatus}>
              Photo {number} · {statusText(photo)}
              {photo.status === 'reading' ? '…' : ''}
            </p>
            <p className={[styles.photoDetail, failed ? styles.photoProblem : ''].filter(Boolean).join(' ')}>{detailText(photo, aiBlocked)}</p>
          </div>
        </div>
        <div className={styles.photoActions}>
          {failed ? (
            <>
              {action('Try again', onRetry, 'primary')}
              {action('Type it instead', onType)}
              {action('Remove', onRemove, 'ghost')}
            </>
          ) : (
            <>
              {aiBlocked ? action('Type it instead', onType) : null}
              {action('Move to…', onMove)}
              {action('Remove', onRemove, 'ghost')}
            </>
          )}
        </div>
      </Card>
    </li>
  );
}
