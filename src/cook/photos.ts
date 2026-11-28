/**
 * A cook photo's images. The camera's file is written to the database as soon as it arrives
 * (design/cook-a-meal-spec.md §5) and shrunk afterwards: to the 1,600 px label size, so printed
 * text stays readable, plus a small thumbnail. Where shrinking fails the file stays as it is.
 */
import type { Id } from '@/domain/types';
import { compressLabel, compressPhoto } from '@/screens/Log/photo';

export interface PreparedPhoto {
  blob: Blob;
  thumb: Blob;
}

export type PreparePhoto = (file: Blob) => Promise<PreparedPhoto>;

export const prepareCookPhoto: PreparePhoto = async (file) => {
  const blob = await compressLabel(file);
  const { thumb } = await compressPhoto(blob);
  return { blob, thumb };
};

/**
 * Photos being shrunk right now, in this tab. The queue waits for one before it claims the photo,
 * so the camera's full file isn't sent when a small one is a moment away. After a reload there's
 * nothing here, and shrinkForSending covers a file that never got shrunk.
 */
const preparing = new Map<Id, Promise<void>>();

/** Marks a photo as being shrunk; call the returned function when that's over, however it went. */
export function beginPreparing(photoId: Id): () => void {
  let finish: () => void = () => undefined;
  preparing.set(
    photoId,
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  return () => {
    preparing.delete(photoId);
    finish();
  };
}

/** Resolves when the photo isn't being shrunk (at once, for most). */
export function photoPrepared(photoId: Id): Promise<void> {
  return preparing.get(photoId) ?? Promise.resolve();
}

/** Anything bigger than this wasn't shrunk (a 1,600 px JPEG is a few hundred KB). */
export const SHRINK_ABOVE_BYTES = 1_500_000;

export async function shrinkForSending(blob: Blob): Promise<Blob> {
  return blob.size > SHRINK_ABOVE_BYTES ? compressLabel(blob) : blob;
}
