import type { GoalTemplate } from '@/domain/types';

/** Route paths (ARCHITECTURE.md §8). Build links with these, never with string literals. */
export const PATHS = {
  today: '/',
  diary: '/diary',
  diaryWeek: '/diary/week',
  /** S49 Search: find any meal by name, item or Place (?q=, ?slot=, ?place=). */
  search: '/diary/search',
  entry: (id: string) => `/diary/entry/${encodeURIComponent(id)}`,
  insights: '/insights',
  weekly: '/insights/weekly',
  /** S37 Target suggestion (and the target history). */
  target: '/insights/target',
  /** S34 Top dishes check: your 30 most-logged dishes, once. */
  dishes: '/insights/dishes',
  /** S35 Timing detail: one day's timing and the week's grid (?day=YYYY-MM-DD, default today). */
  timing: '/insights/timing',
  /** Your plan: weight against the plan, calories against the budget, what workouts added, logs against weight. */
  plan: '/insights/plan',
  more: '/more',
  weight: '/more/weight',
  settings: '/more/settings',
  export: '/more/export',
  /** S39 Backups: sync state, Export now, Restore from a file. */
  backups: '/more/backups',
  /** S38 Reminders: this device's notifications and what to send. */
  reminders: '/more/reminders',
  places: '/more/places',
  place: (id: string) => `/more/places/${encodeURIComponent(id)}`,
  usuals: '/more/usuals',
  pots: '/more/pots',
  /** The old New pot address: it redirects to cooking a meal (?recipe= kept). Link to `cookNew`. */
  potNew: '/more/pots/new',
  pot: (id: string) => `/more/pots/${encodeURIComponent(id)}`,
  /** Starts a cook (or picks up an empty one) and moves on to its own address; ?recipe=<potId> cooks that recipe again. */
  cookNew: '/cook/new',
  /** Cook a meal: one dish in progress. */
  cook: (id: string) => `/cook/${encodeURIComponent(id)}`,
  /** Make my plate: one meal from several pots. */
  logPots: '/log/pots',
  activity: '/more/activity',
  workoutNew: '/more/activity/new',
  /** S41 Goals library. */
  goals: '/more/goals',
  /** S43 New goal, with a template chip picked. */
  goalNew: (template?: GoalTemplate) => (template ? `/more/goals/new?template=${template}` : '/more/goals/new'),
  /** S42 Goal detail / edit. */
  goal: (id: string) => `/more/goals/${encodeURIComponent(id)}`,
  /** Placeholder for screens planned in later phases. */
  soon: (what: string) => `/more/soon/${encodeURIComponent(what)}`,
  estimating: '/log/estimating',
  review: '/log/review',
  plate: '/log/plate',
  ideas: '/ideas',
  /** S50 Photo of a menu. */
  menu: '/ideas/menu',
  setup: '/setup',
  dev: '/dev',
} as const;

/** Sheets open over the current tab via ?sheet=… (plus optional extra params, e.g. rule=drinks). */
export type SheetName = 'log' | 'budget' | 'makan' | 'checkin' | 'evidence';

export const SHEET_NAMES: readonly SheetName[] = ['log', 'budget', 'makan', 'checkin', 'evidence'];

/** Bottom-nav tabs. */
export type Tab = 'today' | 'diary' | 'insights' | 'more';
