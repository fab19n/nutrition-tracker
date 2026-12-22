/**
 * Kira Makan domain model.
 *
 * This file is the shared contract between the engine (src/domain), the data layer (src/db),
 * the estimator (src/estimate) and the UI. Behaviour rules come from
 * personal_food_tracker_product_plan.md (v2); names match design_handoff.md where they overlap.
 *
 * Conventions
 * - `LogicalDay` is 'YYYY-MM-DD' in the user's time zone, after applying the day rollover
 *   (default 5am), so a 2am supper belongs to the previous day.
 * - `Instant` is a UTC ISO-8601 timestamp string.
 * - All energy is kcal; all macros are grams.
 */

export type Id = string;
export type LogicalDay = string;
export type Instant = string;

// ---------------------------------------------------------------------------
// Nutrition primitives
// ---------------------------------------------------------------------------

export interface Macros {
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

export const ZERO_MACROS: Macros = { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };

/** Inclusive kcal range, rounded to the nearest 10 for display. */
export interface KcalRange {
  low: number;
  high: number;
}

/** Where a nutrition value came from (C24 SourceTag). */
/** 'label': read off the pack's nutrition label (photo). */
export type SourceTag = 'yourCorrection' | 'catalogue' | 'label' | 'myfcd' | 'sgfoodid' | 'usda' | 'aiGuess';

export type FoodCategory =
  | 'rice'
  | 'noodles'
  | 'bread'
  | 'drinks'
  | 'kuih'
  | 'protein'
  | 'vegetables'
  | 'tofuEgg'
  | 'gravy'
  | 'soup'
  | 'snack'
  | 'fruit'
  | 'home'
  | 'other';

// ---------------------------------------------------------------------------
// Catalogue (layer 2 of the four food-data layers)
// ---------------------------------------------------------------------------

/**
 * One selectable chip for an item (C22 PortionChips). Macros are absolute for that choice,
 * e.g. Kuah campur › Banjir = 220 kcal, Rice › Mamak big = 430 kcal.
 */
export interface Variant {
  id: string;
  label: string;
  grams?: number;
  macros: Macros;
}

export interface CatalogueItem {
  id: string;
  /** Display name, sentence case, local words as-is ("Kuah campur", "Teh o ais"). */
  name: string;
  /** Other names people type ("teh-o ice", "kopi o peng"). Lowercase. */
  aliases: string[];
  category: FoodCategory;
  /** Unit wording used in captions: "a piece", "a scoop", "a cup", "a plate", "a senduk". */
  unit: string;
  /** Mutually exclusive portion / sugar / gravy choices. At least one. */
  variants: Variant[];
  defaultVariant: number;
  /** Relative uncertainty for the range, e.g. 0.15 = ±15%. Wider for oily/mixed dishes. */
  uncertainty: number;
  source: SourceTag;
  note?: string;
  /** Ids of lighter related items, used for "Lighter swap" suggestions. */
  swaps?: string[];
  /** Ids of extras people add to this dish at the table (chilli flakes on pan mee), offered as one-tap pills on Review. */
  addOns?: string[];
  /** Economy-rice tray dish shown in the plate builder (S24). */
  plateGroup?: 'protein' | 'vegetables' | 'tofuEgg';
  /** Follow-up question worth asking when this item is uncertain (C25). */
  question?: string;
}

// ---------------------------------------------------------------------------
// Profile and settings
// ---------------------------------------------------------------------------

export type Sex = 'male' | 'female';

/** Activity on a day WITHOUT workouts (workouts are added separately). */
export type ActivityLevel = 'sedentary' | 'light' | 'active';

export type ThemePreference = 'system' | 'light' | 'dark';

export type AiEstimateMode = 'auto' | 'always' | 'off';

export interface Profile {
  id: 'me';
  name?: string;
  age: number;
  sex: Sex;
  /** An estimate is fine (5 cm error ≈ 30 kcal/day). */
  heightCm: number;
  weightKgAtSetup: number;
  activity: ActivityLevel;
  /** IANA zone, default 'Asia/Kuala_Lumpur'. */
  timeZone: string;
  /** Hour (0–23) when the logical day rolls over. Default 5. */
  rolloverHour: number;
  /** 1 = Monday. The budget week always starts on this weekday. */
  weekStartsOn: 1;
  /** No day's allowance goes below this. */
  dailyMinimumKcal: number;
  theme: ThemePreference;
  /**
   * When typed or photographed meals go to the AI estimator (undefined = 'auto').
   * auto: only when the offline estimator can't match everything · always · off (offline only).
   */
  aiEstimates?: AiEstimateMode;
  keepPhotos: boolean;
  useLocation: boolean;
  /** First logical day the app was used (drives "day N" and unlock progress). */
  startedOn: LogicalDay;
  setupCompletedAt?: Instant;
  /** When true, the clock is pinned and sample data is shown (see src/domain/clock.ts). */
  demoMode?: boolean;
  /** S38 Reminders. Synced. Missing on older rows and app versions: the defaults. */
  reminders?: ReminderSettings;
}

/** S38 Reminders (decision §10.19). Every field is optional; a missing one is its default. Synced: every device and the server agree. */
export interface ReminderSettings {
  /** Morning check-in push. Default on. */
  checkIn?: boolean;
  /** When it may go, minutes after midnight on the wall clock; 360–720, a multiple of 15. Default 600 (10am). */
  checkInAtMin?: number;
  /** Gap nudges, once unlocked (14 complete days). Default on. */
  gapNudges?: boolean;
  /** Sunday-night weekly review push. Default on. */
  weeklyReview?: boolean;
  /** New target suggestion push. Default on. */
  targetSuggestion?: boolean;
  /** Your own quiet hours (wall-clock minutes after midnight, multiples of 15, from ≠ until). Missing = from your sleep taps. */
  quiet?: { fromMin: number; untilMin: number };
}

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

export type GoalTemplate = 'cut' | 'festive' | 'leanBulk' | 'pause' | 'custom';

/** What the Today hero shows (C07). */
export type HeroMetric = 'kcalLeft' | 'proteinLeft' | 'daysInRange' | 'none';

export type GoalStatus = 'active' | 'saved' | 'draft' | 'template' | 'ended';

export interface TimingRules {
  /** Eating window length cap in hours (Cut default 12). */
  maxWindowHours?: number;
  /** Last meal at least this many hours before a tapped sleep time (Cut default 2). */
  minHoursBeforeSleep?: number;
  /** Flag days with more eating occasions than this (Cut default 5). */
  maxEatingOccasions?: number;
  /** Optional fixed window in minutes after midnight, for custom goals. */
  fixedWindow?: { startMin: number; endMin: number };
}

/** C48 insight toggles: groups of insight rules a goal can turn off. */
export type InsightGroup = 'food' | 'protein' | 'timing' | 'weight';

export interface SuggestionWeights {
  budget: number;
  protein: number;
  familiarity: number;
  variety: number;
  timing: number;
  nearby: number;
}

export interface Goal {
  id: Id;
  name: string;
  template: GoalTemplate;
  heroMetric: HeroMetric;
  status: GoalStatus;
  /** kg per week; positive = lose (cut), negative = gain (bulk), 0 = maintain. */
  paceKgPerWeek: number;
  /** Festive maintain: allowed band around maintenance, e.g. 0.1 = ±10%. */
  rangePct?: number;
  /** Lean bulk: surplus over maintenance in kcal/day. */
  surplusKcal?: number;
  timing: TimingRules;
  suggestionWeights: SuggestionWeights;
  endCondition?: { date?: LogicalDay; weightKg?: number };
  /** Insight groups turned off for this goal (C48). Missing = all on. */
  insightsOff?: InsightGroup[];
  createdAt: Instant;
}

/** Target values over time. A new row for every approved change (never edited in place). */
export interface GoalVersion {
  id: Id;
  goalId: Id;
  effectiveFrom: LogicalDay;
  dailyKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  maintenanceKcal: number;
  /** kg a week the target was set at (new versions only); see paceOf(). */
  paceKgPerWeek?: number;
  reason: 'setup' | 'approvedSuggestion' | 'manualEdit';
  createdAt: Instant;
}

/** Which goal was active, from when. A switch starts at the next rollover. */
export interface GoalPeriod {
  id: Id;
  goalId: Id;
  from: LogicalDay;
  /** Exclusive end; undefined = still active. */
  to?: LogicalDay;
  /** When the switch that made it was booked; breaks ties between periods starting the same day (later wins). Missing on older rows. */
  createdAt?: Instant;
}

// ---------------------------------------------------------------------------
// Places, usuals, pots
// ---------------------------------------------------------------------------

export type PlaceType = 'mamak' | 'economyRice' | 'kopitiam' | 'hawker' | 'home' | 'other';
export type OilLevel = 'low' | 'medium' | 'high';

export interface Place {
  id: Id;
  name: string;
  type: PlaceType;
  /** Saved once, when the Place is created on-site. Never a location history. */
  coords?: { lat: number; lng: number };
  /** Learned defaults: catalogue item id → variant index (e.g. rice → Mamak big). */
  defaultVariants: Record<string, number>;
  oilLevel?: OilLevel;
  /** Only vegetarian food here (a temple, a vegetarian stall): meat-looking dishes are mock meat or soya. */
  vegetarian?: boolean;
  typicalPriceRm?: number;
  /** Economy-rice Places: catalogue ids of the trays this stall usually has. */
  trays?: string[];
  createdAt: Instant;
}

export interface Usual {
  id: Id;
  name: string;
  placeId?: Id;
  slot?: MealSlot;
  items: MealItem[];
  useCount: number;
  /** Manual order on the Usuals screen (S23); lower first. Unset sorts after set, by use count. */
  sortIndex?: number;
  createdAt: Instant;
}

/** Where an ingredient's weight came from, best first. 'typed' is your own figure. */
export type GramsFrom = 'label' | 'scale' | 'count' | 'eye' | 'typed';

/** What kind of raw ingredient this is: it decides how its weight changes in the pot. */
export type IngredientGroup =
  | 'meat'
  | 'fish'
  | 'rawGrain'
  | 'driedLegume'
  | 'leafyVeg'
  | 'otherVeg'
  | 'liquid'
  | 'oil'
  | 'other';

export interface PotIngredient {
  id: Id;
  name: string;
  amount: string;
  macros: Macros;
  source: SourceTag;
  /** Oil gets its own chips (2 / 4 / 6 tbsp). */
  isOil?: boolean;
  /** The amount that went into the pot. With `per100g`, `macros` is always per100g × grams ÷ 100. */
  grams?: number;
  /** Per 100 g as weighed (as photographed: bone and skin are in both). */
  per100g?: Macros;
  gramsFrom?: GramsFrom;
  group?: IngredientGroup;
  /**
   * The offline reader didn't know the food, so its figure is a flat placeholder, not an estimate
   * of this food. The row says so until a kcal of yours replaces it. Never set on a photo read.
   */
  roughGuess?: boolean;
}

export interface Pot {
  id: Id;
  name: string;
  recipeText: string;
  ingredients: PotIngredient[];
  servings: number;
  servingsLeft: number;
  cookedOn: LogicalDay;
  /** Clears itself after 4 days. */
  expiresOn: LogicalDay;
  createdAt: Instant;
  /** The cooked weight read from the pot photo; unset when the servings were set by hand. */
  cookedGrams?: number;
  /** A small JPEG of the cooked pot as a data URL (at most 16,000 characters). */
  thumb?: string;
}

/** Servings a meal item took out of a pot. */
export interface PotLink {
  potId: Id;
  servings: number;
}

// ---------------------------------------------------------------------------
// Meals
// ---------------------------------------------------------------------------

export type MealSlot = 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'supper';

export type LogMethod = 'text' | 'photo' | 'plate' | 'usual' | 'placeOrder' | 'pot' | 'idea' | 'manual' | 'guess';

export type Finished = 'all' | 'most' | 'half';

/** One line on the review screen (C21) and one row of meal_log_items. */
export interface MealItem {
  id: Id;
  name: string;
  catalogueId?: string;
  /** Snapshot of the chip options at log time (so old meals never change). */
  variants?: Variant[];
  selectedVariant?: number;
  /** Macros for ONE unit of the selected variant (or the fixed item). */
  unitMacros: Macros;
  /** e.g. 2 for "Ayam goreng ×2" in the plate builder. */
  quantity: number;
  /**
   * How many people shared this dish (2–10), you included; absent = all yours. `quantity` stays the
   * whole dish, and every total counts your equal share (itemMacros).
   */
  sharedBy?: number;
  /** Relative uncertainty, e.g. 0.15. */
  uncertainty: number;
  source: SourceTag;
  /** Follow-up question still open on the review screen (C25). */
  question?: string;
  /** The estimate before any user correction (kept for audit). */
  original?: { selectedVariant?: number; quantity: number; unitMacros: Macros };
  edited?: boolean;
  /** Offline: the AI estimate hasn't run yet. */
  pendingEstimate?: boolean;
  /** The portion's weight in grams (ml for a drink) as the AI judged it from the photo or the words. */
  portionGrams?: number;
  /**
   * Servings this item actually took from a pot. Kept apart from `quantity`: a pot can give less
   * than the item records (a meal logged again from a pot that was running low).
   */
  fromPot?: PotLink;
}

export type SyncState = 'local' | 'pending' | 'synced';

/** Where a meal's photo lives in the user's Google Drive (decision §10.18). Synced with the meal; optional. */
export interface MealPhotoDrive {
  /** Drive file id of the full photo: a file this app created (drive.file scope). */
  fileId: string;
  /** A square JPEG of about 128 px as a data URL (at most 16,000 characters), so lists show the photo on every device. */
  thumb?: string;
}

export interface MealLog {
  id: Id;
  /** When it was eaten (UTC). */
  eatenAt: Instant;
  logicalDay: LogicalDay;
  slot: MealSlot;
  /** Short display name for the ledger row ("Economy rice", "Roti canai + teh tarik"). */
  name: string;
  items: MealItem[];
  method: LogMethod;
  placeId?: Id;
  priceRm?: number;
  photoId?: Id;
  /** Set once the photo is in Google Drive. Belongs to `photoId`: a write that changes photoId drops it. */
  photoDrive?: MealPhotoDrive;
  /** Original typed text (text and photo-caption flows). */
  text?: string;
  finished: Finished;
  /** Filled in by the check-in ("Fill in a typical one"). */
  isGuess?: boolean;
  /**
   * @deprecated The old meal-level pot link, on single-pot meals saved before items carried their
   * own (`MealItem.fromPot`). Never written any more: read links with src/db/potLinks.ts, which
   * applies this one to the meal's pot item. An edit moves it there.
   */
  fromPot?: PotLink;
  createdAt: Instant;
  updatedAt: Instant;
  /**
   * @deprecated Still written, but nothing reads it: sync keeps its own queue (the syncOutbox
   * table), and the "Waiting to sync" badge comes from there (usePendingMealIds in
   * src/sync/hooks.ts). Sync never sends this field, so each device keeps its own value.
   */
  syncState: SyncState;
}

/**
 * Layer 1 of the food data: your corrections, saved with a scope.
 * Created when the user accepts "Make this the default here?" (C28) or saves a home version.
 */
export interface PersonalItem {
  id: Id;
  name: string;
  catalogueId?: string;
  /** 'place' = only at placeId; 'dish' = everywhere. */
  scope: 'place' | 'dish';
  placeId?: Id;
  variants?: Variant[];
  selectedVariant?: number;
  unitMacros: Macros;
  uncertainty: number;
  /** How many times the user has made this correction. */
  corrections: number;
  createdAt: Instant;
  updatedAt: Instant;
}

// ---------------------------------------------------------------------------
// Weight, workouts, bonuses
// ---------------------------------------------------------------------------

export interface WeightLog {
  id: Id;
  measuredAt: Instant;
  logicalDay: LogicalDay;
  kg: number;
}

export type WorkoutType =
  | 'walking'
  | 'hiking'
  | 'futsal'
  | 'badminton'
  | 'gym'
  | 'running'
  | 'cycling'
  | 'swimming'
  | 'other';

export type Intensity = 'easy' | 'moderate' | 'hard';

export interface Workout {
  id: Id;
  logicalDay: LogicalDay;
  type: WorkoutType;
  minutes: number;
  intensity: Intensity;
  /** Net kcal = (MET − 1) × kg × hours. Added to the week's budget. */
  netKcal: number;
  createdAt: Instant;
}

export interface OneOffBonus {
  id: Id;
  logicalDay: LogicalDay;
  kcal: number;
  reason: string;
  createdAt: Instant;
}

// ---------------------------------------------------------------------------
// Day status (plan §10.1) and week planning
// ---------------------------------------------------------------------------

export type DayStatusKind = 'complete' | 'guess' | 'notCounted' | 'paused' | 'unconfirmed';

export interface DayRecord {
  logicalDay: LogicalDay;
  status: DayStatusKind;
  confirmedAt?: Instant;
  /** Optional "Going to sleep" tap (C61). */
  sleepAt?: Instant;
}

export interface WeekPlan {
  /** Monday of the budget week. */
  weekStart: LogicalDay;
  /** Day the user is saving for (S18), if any. */
  makanDay?: LogicalDay;
  /** This week's focus picked in the weekly review (C44). */
  focus?: { label: string; sub: string; ruleId?: string };
}

// ---------------------------------------------------------------------------
// Insights and suggestions
// ---------------------------------------------------------------------------

export interface InsightFeedback {
  ruleId: string;
  /**
   * 'keepCurrent' is "Keep current" on the target suggestion (ruleId 'targetSuggestion');
   * 'dishCheck' is the top dishes check (ruleId 'topDishes'); 'notice' is a target suggestion
   * waiting for its push (ruleId 'targetNotice') or one some device has seen (ruleId 'targetNoticeSeen').
   */
  feedback: 'useful' | 'notForMe' | 'keepCurrent' | 'dishCheck' | 'notice';
  at: Instant;
  /** "Not for me" pauses the rule for about 4 weeks; "Keep current" hides the suggestion as long; "Not now" hides the top dishes card. */
  pausedUntil?: LogicalDay;
  /** "Keep current" on the target suggestion (ruleId 'targetSuggestion'): the day, the estimate and the version it answered. */
  keptTarget?: { keptOn: LogicalDay; maintenanceKcal: number; versionId: Id };
  /** The top dishes check (S34): the list frozen when it started, the answers, and when it was finished. Missing on older rows and app versions. */
  dishCheck?: DishCheck;
  /** A target suggestion waiting for its push (ruleId 'targetNotice', decision §10.19). Missing on older rows and app versions. */
  targetNotice?: TargetNoticeMark;
  /** The target suggestion some device has seen last (ruleId 'targetNoticeSeen', decision §10.19). Missing on older rows and app versions. */
  targetNoticeSeen?: TargetNoticeSeen;
}

/** The target suggestion the server may push about, once (decision §10.19). */
export interface TargetNoticeMark {
  /** The proposal's noticeKey, `${versionId}:${weekStart}`. */
  key: string;
  weekStart: LogicalDay;
  /** "Based on 3 weeks of data": weeksOfData(estimate.daysUsed). */
  weeks: number;
  markedAt: Instant;
  /** Set when any device has seen the notice (tapped, S37 opened, or a decision made); the push is then never sent. */
  seenAt?: Instant;
}

/**
 * Seen, in a row of its own that only seeing writes: a device that marks the same suggestion before
 * its first pull overwrites the mark (later edit wins), never this, so the push still stays unsent.
 */
export interface TargetNoticeSeen {
  /** The noticeKey seen. */
  key: string;
  seenAt: Instant;
}

/** One dish on the top dishes check, frozen when the check starts. */
export interface DishCheckEntry {
  /** The catalogue id, or `name:` + the normalised name for a dish the catalogue doesn't have. */
  key: string;
  name: string;
  /** Meals it was in over the 8 weeks before the check started. */
  times: number;
  /** The Place its value belongs to, when most of its logs were there (frozen with the list). */
  placeId?: Id;
  answer?: 'right' | 'more' | 'less';
  /** kcal a portion before the answer (the "was ~200" in the result line). */
  fromKcal?: number;
  /** True when the answer wrote a PersonalItem (so "Looks right" on an AI guess says it was saved). */
  saved?: boolean;
}

export interface DishCheck {
  startedOn: LogicalDay;
  dishes: DishCheckEntry[];
  /** Set by Done; nothing is asked after it. */
  doneAt?: Instant;
}

export interface SuggestionEvent {
  id: Id;
  at: Instant;
  role: 'usual' | 'lighterSwap' | 'different' | 'surprise';
  name: string;
  outcome: 'shown' | 'taken' | 'ignored';
}
