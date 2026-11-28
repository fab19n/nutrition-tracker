import { useLayoutEffect, useRef } from 'react';
import { Camera, Keyboard } from 'lucide-react';
import { FOOTER_SPACE_VAR } from '@/components/RangeTotal/RangeTotal';
import { Button } from '@/components/ui/Button';
import type { Id } from '@/domain/types';
import styles from './Cook.module.css';

export interface CaptureBarProps {
  cookId: Id;
  dishName: string;
  /** A photo from the camera, for the dish the button named when it was tapped. */
  onPhoto: (cookId: Id, file: File) => void;
  onType: () => void;
}

/** While the bar shows, publishes how much of the bottom edge it covers, so rows and toasts clear it. */
function useBarSpace() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    const root = document.documentElement;
    const update = () => root.style.setProperty(FOOTER_SPACE_VAR, `${Math.round(bar.offsetHeight)}px`);
    update();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : undefined;
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(FOOTER_SPACE_VAR);
    };
  }, []);
  return ref;
}

/**
 * The two ways to add an ingredient, pinned within thumb's reach: "Snap for <dish>" opens the
 * camera, "Type it" the offline reader. Snapping never waits for an earlier photo.
 */
export function CaptureBar({ cookId, dishName, onPhoto, onType }: CaptureBarProps) {
  const bar = useBarSpace();
  const input = useRef<HTMLInputElement>(null);
  const target = useRef(cookId);

  return (
    <div ref={bar} className={styles.bar}>
      <Button
        className={styles.snap}
        icon={<Camera size={22} strokeWidth={2} />}
        onClick={() => {
          target.current = cookId;
          input.current?.click();
        }}
      >
        Snap for {dishName}
      </Button>
      <Button variant="secondary" size="md" className={styles.typeIt} icon={<Keyboard size={20} strokeWidth={2} />} onClick={onType}>
        Type it
      </Button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        className={styles.file}
        tabIndex={-1}
        aria-label="Ingredient photo"
        onChange={(event) => {
          const picked = event.currentTarget.files?.[0];
          // Cleared so the same file can be chosen again.
          event.currentTarget.value = '';
          if (picked) onPhoto(target.current, picked);
        }}
      />
    </div>
  );
}
