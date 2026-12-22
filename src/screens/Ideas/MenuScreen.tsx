import { useRef, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router';
import { Camera, Images } from 'lucide-react';
import { PATHS } from '@/app/paths';
import { MenuDishRow, type MenuDishRowProps } from '@/components/MenuDishRow/MenuDishRow';
import { SkeletonList } from '@/components/Skeleton/Skeleton';
import { SubScreenHeader } from '@/components/TopBar/TopBar';
import { Button } from '@/components/ui/Button';
import { useMealIdeas, type MealRoom } from '@/db/insightsData';
import { fmtApprox, fmtGrams, fmtRange, fmtRm, roundTo10 } from '@/domain/format';
import { hasMacros, itemsRange, mealMacros } from '@/domain/meal';
import { menuOrderNote, menuVerdict, orderDishes, type RankedDish } from '@/domain/menu';
import { fitFor } from '@/domain/suggestions';
import type { MenuDish, MenuRead } from '@/estimate/menuTypes';
import type { LogNavState } from '@/screens/Log/drafts';
import { useUiStore, type ReviewMeta } from '@/state/ui';
import { ContextLine } from './ContextLine';
import styles from './MenuScreen.module.css';
import { useMenuReader } from './useMenuReader';

/** Only the ideas care about Places nearby; here it's about the room left. */
const NO_PLACES: string[] = [];

function numbersOf(dish: MenuDish): RankedDish {
  const macros = mealMacros({ items: [dish.item], finished: 'all' });
  return hasMacros(dish.item) ? { kcal: macros.kcal, proteinG: macros.proteinG } : { kcal: macros.kcal };
}

/** "RM 12.00 · 24g protein"; a plate for the table says whose numbers these are. */
function detailFor(dish: MenuDish, { proteinG }: RankedDish): string {
  const parts: string[] = [];
  if (dish.priceRm !== null) parts.push(dish.shared ? `${fmtRm(dish.priceRm)} to share` : fmtRm(dish.priceRm));
  if (proteinG !== undefined) parts.push(`${fmtGrams(proteinG)} protein`);
  if (dish.shared) parts.push("for one person's share, without rice");
  if (dish.kcalFrom === 'menu') parts.push('calories from the menu');
  return parts.join(' · ');
}

function rowFor(dish: MenuDish, room: MealRoom): Omit<MenuDishRowProps, 'onLog'> {
  const numbers = numbersOf(dish);
  const row: Omit<MenuDishRowProps, 'onLog'> = { name: dish.item.name, kcalLabel: `${fmtApprox(roundTo10(numbers.kcal))} kcal` };
  if (dish.kcalFrom !== 'menu') row.rangeLabel = `likely ${fmtRange(itemsRange([dish.item]))}`;
  const detail = detailFor(dish, numbers);
  if (detail) row.detail = detail;
  if (room.leftTodayKcal !== null) row.fit = fitFor(numbers.kcal, room.leftTodayKcal);
  return row;
}

interface DishListProps {
  title: string;
  dishes: MenuDish[];
  room: MealRoom;
  onLog: (dish: MenuDish) => void;
}

function DishList({ title, dishes, room, onLog }: DishListProps) {
  if (dishes.length === 0) return null;
  const order = menuOrderNote(dishes.map((dish) => numbersOf(dish).kcal), room.leftTodayKcal);
  return (
    <>
      <h2 className={`t-section ${styles.listTitle}`}>{title}</h2>
      {order ? <p className={styles.order}>{order}</p> : null}
      <ul className={styles.list} aria-label={title}>
        {orderDishes(dishes, room.leftTodayKcal, numbersOf).map((dish) => (
          <MenuDishRow key={dish.item.id} {...rowFor(dish, room)} onLog={() => onLog(dish)} />
        ))}
      </ul>
    </>
  );
}

function MenuResults({ menu, room, onLog }: { menu: MenuRead; room: MealRoom; onLog: (dish: MenuDish) => void }) {
  const mains = menu.dishes.filter((dish) => dish.kind === 'main');
  const extras = menu.dishes.filter((dish) => dish.kind !== 'main');
  // A page of only drinks or desserts is judged by what's on it.
  const judged = (mains.length > 0 ? mains : extras).map((dish) => numbersOf(dish).kcal);
  const verdict = menuVerdict(judged, room.leftTodayKcal);
  return (
    <>
      <div className={styles.summary}>
        {verdict ? <p className={styles.verdict}>{verdict}</p> : null}
        {menu.more ? <p className={styles.note}>{"This isn't the whole menu. Take one page or section at a time to see the rest."}</p> : null}
      </div>
      <DishList title="Dishes" dishes={mains} room={room} onLog={onLog} />
      <DishList title="Sides and drinks" dishes={extras} room={room} onLog={onLog} />
      <p className={styles.footnote}>Estimates from the names on the menu. Portions and oil vary by place.</p>
    </>
  );
}

/** @design S50 Photo of a menu — what's left, take or pick a photo, then its dishes with what fits first. */
export default function MenuScreen() {
  const room = useMealIdeas(NO_PLACES);
  const navigate = useNavigate();
  const kept = useUiStore((s) => s.menu);
  const setReviewDraft = useUiStore((s) => s.setReviewDraft);
  const { state, read, retry, cancel } = useMenuReader(room?.today);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  // The buttons go away while a photo is read; this block keeps the place.
  const block = useRef<HTMLDivElement>(null);

  // This screen took the place of Meal ideas (and Review of this one), so Back puts it back.
  const back = () => navigate(PATHS.ideas, { replace: true, state: { restore: true, fromMenu: true } satisfies LogNavState });
  const header = <SubScreenHeader title="Photo of a menu" onBack={back} />;

  if (!room) {
    return (
      <div className={styles.screen}>
        {header}
        <div className={styles.block}>
          <SkeletonList count={2} label="Loading" />
        </div>
      </div>
    );
  }

  const menu = kept?.day === room.today ? kept.read : null;
  const reading = state.status === 'reading';

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Cleared so the same photo can be picked again.
    e.target.value = '';
    if (!file) return;
    block.current?.focus({ preventScroll: true });
    read(file);
  };
  const log = (dish: MenuDish) => {
    const meta: ReviewMeta = { method: 'text', text: dish.item.name, slot: room.slot };
    // A plate for the table is priced for everyone.
    if (dish.priceRm !== null && !dish.shared) meta.priceRm = dish.priceRm;
    setReviewDraft({
      flow: 'idea',
      title: 'Check your meal',
      items: [{ ...dish.item, unitMacros: { ...dish.item.unitMacros } }],
      meta,
      backTo: PATHS.menu,
    });
    navigate(PATHS.review, { replace: true });
  };

  return (
    <div className={styles.screen}>
      {header}
      <ContextLine ideas={room} hint={false} />
      {reading ? (
        <div ref={block} tabIndex={-1} className={styles.block}>
          <p className={styles.status} role="status">
            Reading the menu… A full page can take up to a minute.
          </p>
          <SkeletonList count={3} label="Reading the menu" />
          <Button variant="ghost" size="md" onClick={() => {
              block.current?.focus({ preventScroll: true });
              cancel();
            }}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <div ref={block} tabIndex={-1} className={styles.block}>
          {state.status === 'failed' ? (
            <p className={styles.status} role="alert">
              {state.note}
            </p>
          ) : null}
          {!menu && state.status === 'idle' ? <p className={styles.status}>One page or section at a time works best. The photo is read once and not kept.</p> : null}
          {state.status === 'failed' && state.retry ? (
            <Button size="md" onClick={() => {
                block.current?.focus({ preventScroll: true });
                retry();
              }}
            >
              Try again
            </Button>
          ) : null}
          <div className={styles.pick}>
            <Button
              variant={menu || (state.status === 'failed' && state.retry) ? 'secondary' : 'primary'}
              size="md"
              icon={<Camera size={20} strokeWidth={2} />}
              onClick={() => camera.current?.click()}
            >
              {menu ? 'New photo' : 'Take photo'}
            </Button>
            <Button variant="secondary" size="md" icon={<Images size={20} strokeWidth={2} />} onClick={() => gallery.current?.click()}>
              Gallery
            </Button>
          </div>
        </div>
      )}
      <input ref={camera} type="file" accept="image/*" capture="environment" className={styles.file} tabIndex={-1} aria-label="Photo of the menu" onChange={onFile} />
      {/* No capture: with it, Android opens the camera and never offers the photos you already have. */}
      <input ref={gallery} type="file" accept="image/*" className={styles.file} tabIndex={-1} aria-label="Photo of the menu from the gallery" onChange={onFile} />
      <div aria-live="polite">{state.status === 'done' ? <p className="sr-only">Menu read.</p> : null}</div>
      {menu && !reading ? <MenuResults menu={menu} room={room} onLog={log} /> : null}
    </div>
  );
}
