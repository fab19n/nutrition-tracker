/**
 * Dishes eaten between several people, as people type them: "siakap stim for 2 people, nasi putih",
 * "maggi goreng share 2 orang", "kongsi bertiga". The words come out before the meal is read (the
 * offline matcher took "share" for a protein shake and "2 orang" for two oranges) and the split goes
 * on the items they belong to (MealItem.sharedBy), so the estimate stays the whole dish.
 *
 * Two kinds, because they say different things about the food on the table:
 * - 'split' ("share 2 orang"): one dish, divided;
 * - 'sized' ("for 2 people"): a dish big enough for two, divided.
 */
import { normaliseName } from '@/data/catalogue';
import { MAX_SHARED_BY, setSharedBy } from '@/domain/meal';
import type { MealItem } from '@/domain/types';

export interface SharedPart {
  /** You included; 1 when the words say it wasn't shared. */
  people: number;
  kind: 'split' | 'sized';
  /** The rest of that part of the text ("siakap stim"); empty when the words stand on their own. */
  dish: string;
}

export interface Sharing {
  /** The text without the sharing words, for the offline matcher. */
  text: string;
  /** The same for the AI, told it is looking at a whole dish so it doesn't estimate one person's share. */
  aiText: string;
  parts: SharedPart[];
  /** The parts of the meal that say nothing about sharing. */
  others: string[];
  /** Every dish as typed, in order: a shared part, or the words of one that isn't. */
  dishes: (SharedPart | string)[];
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, lapan: 8, sembilan: 9, sepuluh: 10,
};
const TOGETHER: Readonly<Record<string, number>> = { berdua: 2, bertiga: 3, berempat: 4, berlima: 5, berenam: 6 };

const N = `(\\d{1,2}|${Object.keys(NUMBER_WORDS).join('|')})`;
const PEOPLE = '(?:people|persons?|ppl|pax|orang|org|of us)';
/** Without a number these are at least two: Review shows the split, so it is easy to put right. */
const SEVERAL = '(?:friends|others|colleagues|kids|children|sons|daughters|brothers|sisters|other people|more people)';
const SHARE = '(?:(?:we|kami|kita)\\s+)?(?:shared|sharing|share|split|dikongsi|berkongsi|kongsi)(?:\\s+(?:it|this|that|them|everything|all|semua))?';
const ONE_PERSON =
  '(?:wife|husband|partner|spouse|girlfriend|boyfriend|friend|colleague|brother|sister|mum|mom|mother|dad|father|son|daughter|kid|child|isteri|suami|kawan|anak|abang|kakak|adik|parents)(?:-(?:kawan|anak|abang|kakak|adik))?';
/** "my wife", "2 kids", "3 orang", "kawan-kawan"; not the "mum's" of "mum's curry". */
const COMPANION = `(?:(?:my|our|a|the|one)\\s+)*(?:${N.replace('(', '(?:')}\\s*(?:${SEVERAL}|${ONE_PERSON}|${PEOPLE})|${SEVERAL}|${ONE_PERSON})\\b(?!['’]s|-)`;
const AND = '\\s*(?:,\\s*(?:(?:and|dan)\\b|&)?|\\b(?:and|dan)\\b|&)\\s*';
const COMPANIONS = `${COMPANION}(?:${AND}${COMPANION})*`;

interface Pattern {
  re: RegExp;
  kind: SharedPart['kind'];
  people: (match: RegExpExecArray) => number;
}

function count(raw: string | undefined): number {
  const word = (raw ?? '').toLowerCase();
  return NUMBER_WORDS[word] ?? Number(word);
}

const SEVERAL_WORD = new RegExp(`parents|-|\\b${SEVERAL}\\b`, 'i');

/** "my wife and 2 kids" → 3. */
function countCompanions(list: string): number {
  const each = list.match(new RegExp(COMPANION, 'gi')) ?? [];
  return each.reduce((sum, one) => {
    const n = new RegExp(`\\b${N}\\b`, 'i').exec(one);
    return sum + (n ? count(n[1]) : SEVERAL_WORD.test(one) ? 2 : 1);
  }, 0);
}

const pattern = (source: string, kind: SharedPart['kind'], people: Pattern['people']): Pattern => ({
  re: new RegExp(`\\b${source}\\b`, 'i'),
  kind,
  people,
});

/** Tried in order: the ones that count the others ("with my wife and 2 kids") before the ones that count everyone. */
const PATTERNS: readonly Pattern[] = [
  pattern(`${SHARE}\\s+(?:with|dengan)\\s+(${COMPANIONS})`, 'split', (m) => countCompanions(m[1] ?? '') + 1),
  pattern(`${SHARE}\\s+(?:(?:by|between|among|amongst|for|antara|untuk)\\s+)?${N}\\s*(?:${PEOPLE}|ways)`, 'split', (m) => count(m[1])),
  pattern(`${SHARE}\\s+(?:by|between|among|amongst|antara)\\s+${N}`, 'split', (m) => count(m[1])),
  pattern(`(?:between|among|antara)\\s+${N}\\s*${PEOPLE}`, 'split', (m) => count(m[1])),
  pattern(`${N}\\s*${PEOPLE}\\s+(?:shared|sharing|share|kongsi)`, 'split', (m) => count(m[1])),
  pattern(`(?:(?:${SHARE}|makan)\\s+)?(${Object.keys(TOGETHER).join('|')})`, 'split', (m) => TOGETHER[(m[1] ?? '').toLowerCase()] ?? 0),
  pattern(`(?:for|untuk|utk)\\s+${N}\\s*${PEOPLE}`, 'sized', (m) => count(m[1])),
];

/** The same places the offline matcher ends an entry; the separators are kept so the text goes back together. */
const SEPARATORS = /([,;+|\n\r]+|(?<!\d)\.|\.(?!\d))/;

function tidy(text: string): string {
  return text
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "tak kongsi dengan kawan", "not for 2 people": the words go, and it's all yours. */
const NEGATION = /\b(?:tak|tidak|bukan|jangan|not|no|never|without|didn['’]?t|don['’]?t|wasn['’]?t|isn['’]?t)\s+$/i;
/** An amount in the dish's own words: "10 satay for 2 people" is ten sticks, not twice ten. */
const AMOUNT = new RegExp(`(?:^|\\s)(?:\\d|(?:half|setengah|${Object.keys(NUMBER_WORDS).join('|')})\\b)`, 'i');
/** What comes after the sharing words is another dish: "maggi goreng share 2 orang and teh ais". */
const NEXT_DISH = /^\s*(?:and|dan|&)\s+/i;
const NEXT_AFTER_SPLIT = /^\s*(?:and|dan|&|with|dengan)\s+/i;

/** "maggi goreng kongsi berdua dengan suami": who the two are, already counted. */
const WHO = new RegExp(`^\\s*(?:with|dengan)\\s+${COMPANIONS}`, 'i');
/** What people say around the sharing words that names no food: "all shared with my wife", "I shared …". */
const FILLER: ReadonlySet<string> = new Set([
  'i', 'im', 'ive', 'weve', 'thats', 'it', 'its', 'was', 'were', 'is', 'are', 'this', 'that', 'these', 'we', 'all', 'everything', 'both', 'only', 'just', 'also', 'but', 'and', 'meal',
  'saya', 'aku', 'kami', 'kita', 'semua', 'semuanya', 'ini', 'itu', 'je', 'saja', 'sahaja', 'makan', 'dan',
]);

/** The words that name food, or '' when only filler is left. */
function dishIn(words: string): string {
  const text = tidy(words);
  return text.toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).every((word) => word === '' || FILLER.has(word)) ? '' : text;
}

function readPart(part: string): (SharedPart & { next: string }) | undefined {
  for (const { re, kind, people } of PATTERNS) {
    const match = re.exec(part);
    if (!match) continue;
    const n = people(match);
    if (!Number.isInteger(n) || n < 2 || n > MAX_SHARED_BY) continue;
    const lead = part.slice(0, match.index);
    const before = lead.replace(NEGATION, '');
    const after = part.slice(match.index + match[0].length).replace(WHO, ' ');
    const another = dishIn(before) ? (kind === 'split' ? NEXT_AFTER_SPLIT : NEXT_DISH).exec(after) : null;
    const dish = dishIn(another ? before : `${before} ${after}`);
    return {
      dish,
      people: before === lead ? n : 1,
      kind: kind === 'sized' && before === lead && !AMOUNT.test(dish) ? 'sized' : 'split',
      next: another ? after.slice(another[0].length) : '',
    };
  }
  return undefined;
}

/** Joins "a", ",", "", "," "b" back into "a, b": a part that only spoke of sharing leaves no hole. */
function joinParts(parts: readonly { text: string; separator: string }[]): string {
  let joined = '';
  let separator = '';
  for (const part of parts) {
    if (part.text) {
      joined += joined ? `${separator.trim() === '' ? '\n' : separator} ${part.text}` : part.text;
      separator = part.separator;
    }
  }
  return joined.trim();
}

/** The sharing words in a typed meal or a photo caption, or undefined when there are none. */
export function readSharing(text: string): Sharing | undefined {
  // "shared with my wife, son and daughter" is one list of people, not three dishes.
  const listed = text.replace(new RegExp(`\\b(?:with|dengan)\\s+${COMPANIONS}`, 'gi'), (list) => list.replace(new RegExp(AND, 'gi'), ' and '));
  const pieces = listed.split(SEPARATORS);
  const dishes: (SharedPart | string)[] = [];
  const plain: { text: string; separator: string }[] = [];
  const forAi: { text: string; separator: string }[] = [];
  const add = (piece: string, separator: string): void => {
    const found = readPart(piece);
    if (!found) {
      const words = tidy(piece);
      if (words) dishes.push(words);
      plain.push({ text: words, separator });
      forAi.push({ text: words, separator });
      return;
    }
    const { next, ...part } = found;
    const after = next ? ',' : separator;
    dishes.push(part);
    plain.push({ text: part.dish, separator: after });
    const whole = part.kind === 'sized' ? ` (whole dish, sized for ${part.people} people)` : part.people > 1 ? ' (the whole dish)' : '';
    forAi.push({ text: part.dish ? `${part.dish}${whole}` : '', separator: after });
    if (next) add(next, separator);
  };
  for (let i = 0; i < pieces.length; i += 2) add(pieces[i] ?? '', pieces[i + 1] ?? '');
  const parts = dishes.filter((dish) => typeof dish !== 'string');
  if (parts.length === 0) return undefined;
  return { text: joinParts(plain), aiText: joinParts(forAi), parts, others: dishes.filter((dish) => typeof dish === 'string'), dishes };
}

/** Words many dishes share: the way it's cooked or served says next to nothing, the kind of food a little. */
const COOKING_WORDS: ReadonlySet<string> = new Set([
  'goreng', 'masak', 'stim', 'steam', 'steamed', 'fried', 'stir', 'grilled', 'bakar', 'rebus', 'boiled', 'roast', 'roasted',
  'and', 'dan', 'with', 'dengan', 'the', 'big', 'small', 'besar', 'kecil', 'whole', 'dish', 'plate', 'ais', 'panas',
]);
const FOOD_WORDS: ReadonlySet<string> = new Set([
  'nasi', 'rice', 'mee', 'noodle', 'noodles', 'bihun', 'roti', 'ayam', 'chicken', 'ikan', 'fish', 'daging', 'beef', 'telur', 'egg',
  'teh', 'tea', 'kopi', 'coffee', 'sup', 'soup', 'kari', 'curry', 'sambal', 'sayur', 'vegetable', 'vegetables', 'kuih',
]);

/** At or over this, the words and the item are the same dish; below, they only might be. */
const SAME_DISH = 10;
/** One cooking word in common is no sign at all. */
const MAYBE = 2;

/** How surely an item is the dish these words name: 0 not at all, SAME_DISH and up surely. */
export function likeness(dish: string, ids: ReadonlySet<string>, item: Pick<MealItem, 'name' | 'catalogueId'>): number {
  const wanted = normaliseName(dish);
  const name = normaliseName(item.name);
  if (wanted === name) return 1000;
  const words = new Set(name.split(' '));
  const own = wanted.split(' ').filter((word) => word.length >= 3);
  let score = item.catalogueId !== undefined && ids.has(item.catalogueId) ? 500 : 0;
  for (const word of own) if (words.has(word)) score += COOKING_WORDS.has(word) ? 1 : FOOD_WORDS.has(word) ? MAYBE : SAME_DISH;
  // "ikan bakar" is the "Ikan pari bakar" on the table.
  if (score >= MAYBE && own.every((word) => words.has(word))) score += SAME_DISH;
  return score >= MAYBE ? score : 0;
}

export interface SharingOptions {
  /** A photo shows food the caption may not name, so a caption's only dish needn't be the whole meal. */
  photo?: boolean;
  /** The offline reading of a few of the words, so "milo ais" finds "Iced Milo". */
  read?: (words: string) => readonly MealItem[];
  /** Offline portions are one person's, so a dish "for 2 people" is two of them. */
  sizeUp?: boolean;
}

/** Which typed dish each item is, as an index into `names`; undefined when nothing says. */
function ownersOf(items: readonly MealItem[], names: readonly string[], opts: SharingOptions): (number | undefined)[] {
  const readings = names.map((name) => opts.read?.(name) ?? []);
  // Read one by one the dishes give the same items in the same order: no need to compare names.
  const inOrder = readings.flatMap((reading, owner) => reading.map((item) => ({ name: item.name, owner })));
  if (inOrder.length === items.length && inOrder.every((read, i) => read.name === items[i]?.name)) return inOrder.map((read) => read.owner);

  const ids = readings.map((reading) => new Set(reading.flatMap((item) => item.catalogueId ?? [])));
  const best = items.map((item) => {
    const scores = names.map((name, i) => likeness(name, ids[i] ?? new Set<string>(), item));
    const score = Math.max(0, ...scores);
    return { score, owner: score > 0 ? scores.indexOf(score) : undefined };
  });
  // A dish found for sure isn't also everything that only shares a word with it.
  const sure = new Set(best.filter((b) => b.score >= SAME_DISH).map((b) => b.owner));
  const owners = best.map((b) => (b.score < SAME_DISH && sure.has(b.owner) ? undefined : b.owner));
  // The estimator called a dish something else: typed dishes come back in the order they were typed.
  if (!opts.photo && items.length === names.length) {
    return owners.map((owner, i) => owner ?? (owners.includes(i) ? undefined : i));
  }
  return owners;
}

/** Puts the split on the items each part names; the rest of the meal stays all yours. */
export function applySharing(items: readonly MealItem[], sharing: Sharing, opts: SharingOptions = {}): MealItem[] {
  const named = sharing.dishes.filter((dish) => typeof dish === 'string' || dish.dish !== '');
  const names = named.map((dish) => (typeof dish === 'string' ? dish : dish.dish));
  const owners = ownersOf(items, names, opts);
  const share = (item: MealItem, part: SharedPart, index: number): MealItem => {
    const counted = AMOUNT.test(names[owners[index] ?? -1] ?? '');
    const sized = opts.sizeUp && part.kind === 'sized' && !counted && item.quantity === 1 ? { ...item, quantity: part.people } : item;
    return setSharedBy(sized, part.people);
  };
  const isTarget = (part: SharedPart, index: number): boolean => {
    const at = named.indexOf(part);
    if (named.length === 1 && (!opts.photo || !owners.includes(at))) return true;
    // Nothing goes by that name: it's what no other words claim.
    return owners.includes(at) ? owners[index] === at : owners[index] === undefined;
  };

  // Words on their own cover the whole meal, so they go first and a named dish keeps its own split.
  let shared = [...items];
  for (const part of sharing.parts) if (part.dish === '') shared = shared.map((item, index) => share(item, part, index));
  for (const part of sharing.parts) if (part.dish !== '') shared = shared.map((item, index) => (isTarget(part, index) ? share(item, part, index) : item));
  return shared;
}
