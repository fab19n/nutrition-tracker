/**
 * Offline recipe splitter for pots (S27, plan §9.7).
 *
 * Takes a recipe typed the way you'd text it ("1 ekor ayam, 1 tin santan, 3 kentang, 4 sudu
 * minyak, rempah kari, bawang") and turns it into pot ingredients:
 *
 * - Lines split on commas, semicolons, new lines, "+", "&", "dan" and "and". Headings are dropped
 *   ("Bahan-bahan:", "Untuk 8 orang", a title before a colon or on the first line), "Cara:" ends
 *   the list, and "1,5 kg" is a decimal.
 * - Each line's quantity is read from digits ("3", "1.5", "1/2", "½", "2-3"), words ("satu",
 *   "dua", "setengah", "half") or a "se-" unit ("seekor", "secawan"), before or after the name
 *   ("minyak 4 sudu").
 * - Units: ekor / whole, tin / can, kotak / peket / bungkus / pack, sudu / tbsp, sudu kecil / tsp,
 *   cawan / cup, g, kg, ml, l, biji / ketul / potong / pieces, keping, ikat, batang, helai, inci,
 *   ulas / cloves, senduk. Gram and millilitre values come from the portion dictionary
 *   (src/data/portionUnits.ts).
 * - Names match the pot-ingredient catalogue entries first (cooking oil, santan, ayam seekor,
 *   kentang, rempah and bawang, gula, susu pekat), then a few raw ingredients whose catalogue
 *   match is a cooked dish (gula melaka, ikan bilis, mee kuning, tauhu, tempe), then general
 *   catalogue foods. Macros scale by grams where both sides know them, else by count.
 * - Chicken by the piece ("8 ketul", "2 peha", "sayap ayam 10", "ayam 8") counts pieces with
 *   bone, not whole birds.
 * - Oil becomes one `isOil` ingredient (summed in tablespoons, listed last) for the 2 / 4 / 6 tbsp
 *   chips. Spices, onion and garlic share one "Rempah and bawang" line for the whole pot.
 * - Anything else becomes an "AI guess" ingredient with a rough kcal the user can edit.
 *
 * Weights (Cook a meal, design/cook-a-meal-spec.md): a row with `per100g` is weight-based, and its
 * macros are always per100g × grams ÷ 100. With `{ weights: true }` the reader also gives a line
 * its grams, per-100 g values and food group, but only where they're reliably known: a typed
 * weight, oil by the spoon (13.5 g a tbsp), water by volume and raw rice by the cup. Editing such
 * a row never leaves old grams or per100g behind (reestimateIngredient, withIngredientKcal).
 *
 * Pure and offline (a typed ingredient never calls AI, ARCHITECTURE.md §10.8). Never throws:
 * unreadable input gives an empty list.
 */
import { CATALOGUE_TERMS, byId, defaultVariantOf, normaliseName } from '@/data/catalogue';
import { portionUnit } from '@/data/portionUnits';
import { fmtInt } from '@/domain/format';
import { scaleMacros, sumMacros } from '@/domain/meal';
import type { CatalogueItem, IngredientGroup, Macros, PotIngredient, SourceTag } from '@/domain/types';
import { editDistance } from './local/fuzzy';

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

export type RecipeUnit =
  | 'whole'
  | 'can'
  | 'pack'
  | 'tbsp'
  | 'tsp'
  | 'cup'
  | 'g'
  | 'kg'
  | 'ml'
  | 'l'
  | 'piece'
  | 'slice'
  | 'bunch'
  | 'stalk'
  | 'leaf'
  | 'inch'
  | 'clove'
  | 'senduk';

/** Unit words, longest first so "sudu kecil" wins over "sudu". */
const UNIT_WORDS: readonly (readonly [words: string, unit: RecipeUnit])[] = [
  ['sudu kecil', 'tsp'],
  ['sudu teh', 'tsp'],
  ['sudu besar', 'tbsp'],
  ['sudu makan', 'tbsp'],
  ['teaspoons', 'tsp'],
  ['teaspoon', 'tsp'],
  ['tsp', 'tsp'],
  ['tablespoons', 'tbsp'],
  ['tablespoon', 'tbsp'],
  ['tbsp', 'tbsp'],
  ['tbs', 'tbsp'],
  ['sudu', 'tbsp'],
  ['ekor', 'whole'],
  ['whole', 'whole'],
  ['tin', 'can'],
  ['tins', 'can'],
  ['can', 'can'],
  ['cans', 'can'],
  ['kotak', 'pack'],
  ['pek', 'pack'],
  ['peket', 'pack'],
  ['paket', 'pack'],
  ['pkt', 'pack'],
  ['bungkus', 'pack'],
  ['packet', 'pack'],
  ['packets', 'pack'],
  ['pack', 'pack'],
  ['packs', 'pack'],
  ['cawan', 'cup'],
  ['cups', 'cup'],
  ['cup', 'cup'],
  ['grams', 'g'],
  ['gram', 'g'],
  ['gm', 'g'],
  ['gr', 'g'],
  ['g', 'g'],
  ['kilogram', 'kg'],
  ['kilos', 'kg'],
  ['kilo', 'kg'],
  ['kg', 'kg'],
  ['millilitres', 'ml'],
  ['millilitre', 'ml'],
  ['milliliters', 'ml'],
  ['milliliter', 'ml'],
  ['mililiter', 'ml'],
  ['ml', 'ml'],
  ['litres', 'l'],
  ['litre', 'l'],
  ['liters', 'l'],
  ['liter', 'l'],
  ['l', 'l'],
  ['biji', 'piece'],
  ['buah', 'piece'],
  ['ketul', 'piece'],
  ['potong', 'piece'],
  ['pieces', 'piece'],
  ['piece', 'piece'],
  ['pcs', 'piece'],
  ['pc', 'piece'],
  ['keping', 'slice'],
  ['kpg', 'slice'],
  ['slices', 'slice'],
  ['slice', 'slice'],
  ['ikat', 'bunch'],
  ['bunches', 'bunch'],
  ['bunch', 'bunch'],
  ['batang', 'stalk'],
  ['stalks', 'stalk'],
  ['stalk', 'stalk'],
  ['sticks', 'stalk'],
  ['stick', 'stalk'],
  ['helai', 'leaf'],
  ['inci', 'inch'],
  ['inches', 'inch'],
  ['inch', 'inch'],
  ['ulas', 'clove'],
  ['cloves', 'clove'],
  ['clove', 'clove'],
  ['senduk', 'senduk'],
  ['ladles', 'senduk'],
  ['ladle', 'senduk'],
];

/** Units that mean "one" on their own ("tin santan", "ekor ayam"); counting words like "biji" need a number. */
const BARE_UNITS = new Set<RecipeUnit>(['whole', 'can', 'pack', 'tbsp', 'tsp', 'cup', 'senduk', 'bunch']);

/** Units that count things ("3 biji", "2 keping", "1 ikat") rather than measure them. */
const COUNT_UNITS = new Set<RecipeUnit>(['piece', 'slice', 'bunch', 'stalk', 'leaf', 'inch', 'clove']);

/** Units a raw ingredient is bought or weighed in; a cooked dish never comes "1 ekor" or "500 g" in a recipe. */
const RAW_UNITS = new Set<RecipeUnit>(['whole', 'g', 'kg', 'ml', 'l', 'can', 'pack']);

/** Spoon and cup measures, which need a density to become grams. */
const VOLUME_UNITS = new Set<RecipeUnit>(['tbsp', 'tsp', 'cup']);

/** How each unit reads in an ingredient's amount ("1 ekor", "4 tbsp", "3 biji"). */
const UNIT_LABEL: Record<RecipeUnit, string> = {
  whole: 'ekor',
  can: 'tin',
  pack: 'kotak',
  tbsp: 'tbsp',
  tsp: 'tsp',
  cup: 'cawan',
  g: 'g',
  kg: 'kg',
  ml: 'ml',
  l: 'l',
  piece: 'biji',
  slice: 'keping',
  bunch: 'ikat',
  stalk: 'batang',
  leaf: 'helai',
  inch: 'inci',
  clove: 'ulas',
  senduk: 'senduk',
};

/** Recipe measures from the portion dictionary (with the values it documents as fallbacks). */
const TBSP_ML = portionUnit('tbsp')?.ml ?? 15;
const TSP_ML = portionUnit('tsp')?.ml ?? 5;
const CUP_ML = portionUnit('cup')?.ml ?? 250;
const CAN_G = portionUnit('can-santan')?.grams ?? 400;
const PACK_G = portionUnit('pack-santan')?.grams ?? 200;
const SENDUK_G = portionUnit('senduk')?.grams ?? 150;
const WHOLE_CHICKEN_G = portionUnit('whole-chicken')?.grams ?? 1500;
/** A ketul of chicken with bone (the portion dictionary's chicken piece). */
const CHICKEN_PIECE_G = portionUnit('piece-chicken')?.grams ?? 120;
/** A garlic or shallot clove. Not in the portion dictionary, whose "ulas" is a durian seed. */
const CLOVE_G = 5;

/** grams per millilitre for the liquids recipes measure by the spoon (portionUnits notes: oil 13.5 g, sugar 12 g, condensed milk 19 g a tbsp). */
const DENSITY: Record<string, number> = {
  'minyak-masak': 13.5 / 15,
  gula: 12 / 15,
  'susu-pekat': 19 / 15,
};

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const NUMBER_WORDS: Record<string, number> = {
  satu: 1,
  dua: 2,
  tiga: 3,
  empat: 4,
  lima: 5,
  enam: 6,
  tujuh: 7,
  lapan: 8,
  sembilan: 9,
  sepuluh: 10,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  setengah: 0.5,
  separuh: 0.5,
  half: 0.5,
  suku: 0.25,
  quarter: 0.25,
};

/** "a can of santan", "an onion": only at the start of a line. */
const ARTICLES = new Set(['a', 'an']);
/** Words between the amount and the name ("2 cups of water", "half a cup"). */
const FILLERS = new Set(['of', 'x', 'a', 'an']);

const POT_INGREDIENT_IDS = {
  oil: 'minyak-masak',
  aromatics: 'rempah-bawang',
  chicken: 'ayam-seekor',
} as const;

/** Display names on a pot (the catalogue names suit a menu, these suit a recipe). */
const RECIPE_NAMES: Record<string, string> = {
  [POT_INGREDIENT_IDS.chicken]: 'Ayam',
  [POT_INGREDIENT_IDS.aromatics]: 'Rempah and bawang',
  [POT_INGREDIENT_IDS.oil]: 'Cooking oil',
};

const AROMATIC_WORDS = [
  'kari',
  'curry',
  'curry paste',
  'rempah ratus',
  'perencah',
  'halia',
  'ginger',
  'serai',
  'lemongrass',
  'lengkuas',
  'galangal',
  'kunyit',
  'turmeric',
  'cili',
  'cili kering',
  'cili padi',
  'chilli',
  'chili',
  'chillies',
  'daun kari',
  'curry leaves',
  'daun pandan',
  'pandan',
  'daun limau purut',
  'kayu manis',
  'cinnamon',
  'bunga lawang',
  'star anise',
  'pelaga',
  'buah pelaga',
  'cardamom',
  'cengkih',
  'cengkeh',
  'jintan',
  'jintan manis',
  'jintan putih',
  'cumin',
  'ketumbar',
  'coriander',
  'lada',
  'lada hitam',
  'lada putih',
  'pepper',
  'black pepper',
  'shallot',
  'shallots',
  'onions',
  'belacan',
  'asam jawa',
  'asam keping',
  'tamarind',
  'herbs',
  'spices',
  // Two words, so it's found before "garam" (salt) is.
  'garam masala',
];

type RecipeTarget = { kind: 'food'; id: string } | { kind: 'raw'; id: string } | { kind: 'zero'; name: string };

/**
 * Raw ingredients whose catalogue match is a cooked dish ("ikan bilis" is the fried side with
 * peanuts, "tempe" is tempe goreng, "mee kuning" is economy-rice mee goreng). A recipe lists the
 * oil on its own line, so the cooked values would count it twice.
 */
interface RawIngredient {
  name: string;
  /** Normalised names and aliases. */
  terms: readonly string[];
  /** Per 100 g as bought. */
  per100g: Macros;
  /** What a bare count means ("tauhu 2" → 2 keping). */
  unit: RecipeUnit;
  /** The amount when the line gives none. */
  usual: number;
  /** Grams in one keping / biji / ikat. */
  pieceG: number;
  /** Grams in a peket / bungkus / kotak. */
  packG: number;
  /** Grams per millilitre, for spoon and cup measures (dried anchovies fill a cup at about 90 g). */
  density: number;
  /** How a unit reads on this ingredient ("1 peket" of noodles, not "1 kotak"). */
  labels?: Partial<Record<RecipeUnit, string>>;
  /** How its weight changes in the pot. */
  group: IngredientGroup;
  /** A cup of it is a standard measure, so cups give a reliable weight (raw rice). */
  cupIsWeight?: boolean;
  /** Grams in one of the cups it's measured with, when that isn't a 250 ml cup (the rice cooker's cup). */
  cupGrams?: number;
  /**
   * Read only while cooking a meal (`weights`), and only as a line's whole name: "rice" there is
   * the raw grain, but "rice flour" is not. New pot reads these as it always has.
   */
  cookOnly?: boolean;
  /** Read only when the line says how much ("1 tbsp chilli flakes"); a bare "rempah kari" stays the pot's spice allowance. */
  measuredOnly?: boolean;
  /** The row keeps the name as typed ("Sesame oil" style): one entry covers many sauces or spices. */
  typedName?: boolean;
  /** Any amount the line gives is a weight to rely on (spoons and pieces of a seasoning are small either way). */
  amountIsWeight?: boolean;
}

/**
 * A sauce, spice or fresh aromatic, read only while cooking a meal. Measured by the spoon unless
 * `extra` says otherwise. Typed as a line of its own with an amount, it is counted by that amount,
 * not as the whole pot's spice allowance (250 kcal for "1 tbsp chilli flakes" was the bug).
 */
function seasoning(terms: readonly string[], per100g: Macros, density: number, extra: Partial<RawIngredient> = {}): RawIngredient {
  return {
    name: sentenceCase(terms[0] ?? 'Seasoning'),
    terms,
    per100g,
    unit: 'tbsp',
    usual: 1,
    pieceG: 1,
    packG: 250,
    density,
    group: 'other',
    cookOnly: true,
    typedName: true,
    amountIsWeight: true,
    ...extra,
  };
}

/**
 * Raw rice by the cup means the rice cooker's own measuring cup (180 ml), as used at home. It
 * holds about 150 g of raw white rice; a 250 ml kitchen cup would hold about 200 g.
 */
export const RICE_CUP_ML = 180;
export const RICE_CUP_GRAMS = 150;

const RAW_INGREDIENTS: Readonly<Record<string, RawIngredient>> = {
  beras: {
    name: 'Beras',
    // Cooked rice keeps its own catalogue names ("nasi", "steamed rice").
    terms: [
      'beras',
      'beras basmathi',
      'beras basmati',
      'beras wangi',
      'beras pulut',
      'beras ponni',
      'beras jasmine',
      'beras putih',
      'beras perang',
      'beras biasa',
      'rice',
      'basmati rice',
      'basmathi rice',
      'white basmati rice',
      'white rice',
      'plain rice',
      'ponni',
      'ponni rice',
      'ponni boiled rice',
      'parboiled rice',
      'jasmine rice',
      'fragrant rice',
      'brown rice',
      'raw rice',
      'raw white rice',
      'uncooked rice',
    ],
    cookOnly: true,
    per100g: { kcal: 360, proteinG: 7, carbsG: 79, fatG: 0.7 },
    unit: 'cup',
    usual: 1,
    pieceG: 200,
    packG: 1000,
    density: RICE_CUP_GRAMS / RICE_CUP_ML,
    group: 'rawGrain',
    cupIsWeight: true,
    cupGrams: RICE_CUP_GRAMS,
  },
  'dhal-kering': {
    name: 'Dhal',
    terms: [
      'dhal',
      'dal',
      'kacang dhal',
      'kacang dal',
      'dhal kuning',
      'lentils',
      'dried lentils',
      'red lentils',
      'green lentils',
      'brown lentils',
      'raw dhal',
      'dry dhal',
      'dried dhal',
      // The split pulses by name.
      ...['toor', 'thoor', 'tur', 'moong', 'mung', 'masoor', 'chana', 'urad', 'yellow'].flatMap((kind) => [`${kind} dhal`, `${kind} dal`]),
    ],
    per100g: { kcal: 345, proteinG: 24, carbsG: 60, fatG: 1.5 },
    unit: 'cup',
    usual: 1,
    pieceG: 200,
    packG: 500,
    density: 0.8,
    group: 'driedLegume',
    cookOnly: true,
  },
  'gula-melaka': {
    name: 'Gula melaka',
    terms: ['gula melaka', 'gula merah', 'gula kabung', 'gula aren', 'palm sugar'],
    per100g: { kcal: 380, proteinG: 0.4, carbsG: 94, fatG: 0.1 },
    unit: 'slice',
    usual: 1,
    pieceG: 45,
    packG: 500,
    density: 0.8,
    group: 'other',
  },
  'ikan-bilis-kering': {
    name: 'Ikan bilis',
    terms: ['ikan bilis', 'ikan bilis kering', 'bilis', 'dried anchovies', 'anchovies', 'anchovy'],
    per100g: { kcal: 280, proteinG: 55, carbsG: 0, fatG: 6.5 },
    unit: 'cup',
    usual: 0.5,
    pieceG: 3,
    packG: 150,
    density: 0.36,
    group: 'other',
  },
  'mee-kuning': {
    name: 'Mee kuning',
    terms: ['mee kuning', 'mi kuning', 'mee kuning basah', 'mee basah', 'yellow mee', 'yellow noodles'],
    per100g: { kcal: 170, proteinG: 6, carbsG: 33, fatG: 1.5 },
    unit: 'pack',
    usual: 1,
    pieceG: 450,
    packG: 450,
    density: 0.45,
    labels: { pack: 'peket' },
    group: 'other',
  },
  tauhu: {
    name: 'Tauhu',
    terms: ['tauhu', 'tahu', 'taufu', 'tofu', 'tauhu keras', 'tauhu putih', 'firm tofu'],
    per100g: { kcal: 110, proteinG: 11, carbsG: 2, fatG: 6.5 },
    unit: 'slice',
    usual: 1,
    pieceG: 100,
    packG: 400,
    density: 1,
    group: 'other',
  },
  tempe: {
    name: 'Tempe',
    terms: ['tempe', 'tempeh'],
    per100g: { kcal: 195, proteinG: 19, carbsG: 8, fatG: 10.5 },
    unit: 'slice',
    usual: 1,
    pieceG: 80,
    packG: 150,
    density: 1,
    group: 'other',
  },

  // Sauces by the spoon (per 100 g; grams per ml from the bottle's thickness). With no amount a
  // sauce is a tablespoon, not the 150 kcal placeholder.
  kicap: seasoning(
    ['soy sauce', 'light soy sauce', 'soya sauce', 'kicap', 'kicap cair', 'kicap masin', 'sos soya'],
    { kcal: 55, proteinG: 8, carbsG: 5, fatG: 0.5 },
    1.1,
  ),
  'kicap-pekat': seasoning(
    ['dark soy sauce', 'dark soy', 'thick soy sauce', 'kicap pekat', 'kicap hitam'],
    { kcal: 110, proteinG: 3, carbsG: 24, fatG: 0 },
    1.25,
  ),
  'kicap-manis': seasoning(
    ['kicap manis', 'sweet soy sauce', 'sweet sauce', 'kecap manis', 'sweet dark soy sauce', 'thick sweet soy sauce'],
    { kcal: 280, proteinG: 3, carbsG: 66, fatG: 0 },
    1.3,
  ),
  'sos-tiram': seasoning(['oyster sauce', 'sos tiram'], { kcal: 90, proteinG: 2, carbsG: 20, fatG: 0.2 }, 1.2),
  'sos-ikan': seasoning(['fish sauce', 'sos ikan'], { kcal: 35, proteinG: 5, carbsG: 3.6, fatG: 0 }, 1.2),

  // Spices and aromatics, only when the line measures them.
  'rempah-kering': seasoning(
    [
      'chilli flakes', 'chili flakes', 'chile flakes', 'red chilli flakes', 'red pepper flakes', 'crushed chilli', 'crushed red pepper',
      'chilli powder', 'chili powder', 'serbuk cili', 'cili serbuk', 'cili kering', 'dried chilli', 'dried chillies', 'paprika',
      'curry powder', 'serbuk kari', 'rempah kari', 'rempah ratus', 'serbuk rempah', 'garam masala', 'five spice', 'five spice powder',
      'turmeric', 'turmeric powder', 'serbuk kunyit', 'cumin', 'cumin powder', 'ground cumin', 'jintan', 'jintan putih', 'jintan manis',
      'serbuk jintan', 'fennel seeds', 'coriander powder', 'ground coriander', 'coriander seeds', 'ketumbar', 'serbuk ketumbar',
      'pepper', 'black pepper', 'ground black pepper', 'white pepper', 'ground white pepper', 'lada', 'lada hitam', 'lada putih',
      'lada sulah', 'serbuk lada', 'cinnamon', 'cinnamon powder', 'kayu manis', 'star anise', 'bunga lawang', 'cardamom', 'pelaga',
      'buah pelaga', 'cengkih', 'cengkeh', 'mustard seeds', 'biji sawi', 'fenugreek', 'halba',
    ],
    { kcal: 310, proteinG: 12, carbsG: 50, fatG: 10 },
    // About 7 g a tablespoon of ground spice, 5 g of flakes.
    0.45,
    { measuredOnly: true },
  ),
  'cili-kisar': seasoning(
    ['cili kisar', 'cili boh', 'chilli paste', 'chili paste', 'blended chilli', 'sambal paste'],
    { kcal: 120, proteinG: 3, carbsG: 15, fatG: 6 },
    1,
    { measuredOnly: true },
  ),
  'bawang-putih': seasoning(
    ['garlic', 'garlic clove', 'garlic cloves', 'bawang putih', 'ulas bawang putih', 'cloves garlic'],
    { kcal: 149, proteinG: 6.4, carbsG: 33, fatG: 0.5 },
    0.6,
    { measuredOnly: true, unit: 'clove', pieceG: 5 },
  ),
  'bawang-merah': seasoning(
    ['shallot', 'shallots', 'bawang merah', 'bawang kecil', 'red onion', 'red onions'],
    { kcal: 72, proteinG: 2.5, carbsG: 17, fatG: 0.1 },
    0.6,
    { measuredOnly: true, unit: 'piece', pieceG: 15 },
  ),
  'bawang-besar': seasoning(
    ['onion', 'onions', 'bawang besar', 'big onion', 'big onions', 'yellow onion', 'white onion', 'bawang holland'],
    { kcal: 40, proteinG: 1.1, carbsG: 9.3, fatG: 0.1 },
    0.6,
    { measuredOnly: true, unit: 'piece', pieceG: 150 },
  ),
  halia: seasoning(
    ['ginger', 'halia', 'fresh ginger', 'ginger root'],
    { kcal: 80, proteinG: 1.8, carbsG: 18, fatG: 0.8 },
    0.6,
    { measuredOnly: true, unit: 'inch', pieceG: 10 },
  ),
  'cili-segar': seasoning(
    [
      'chilli', 'chili', 'chillies', 'chilies', 'red chilli', 'red chillies', 'green chilli', 'green chillies', 'cili', 'cili merah',
      'cili hijau', 'cili padi', 'bird eye chilli', 'birds eye chilli', 'fresh chilli',
    ],
    { kcal: 40, proteinG: 1.9, carbsG: 8.8, fatG: 0.4 },
    0.5,
    { measuredOnly: true, unit: 'piece', pieceG: 10 },
  ),
  serai: seasoning(
    ['lemongrass', 'serai', 'batang serai'],
    { kcal: 99, proteinG: 1.8, carbsG: 25, fatG: 0.5 },
    0.5,
    { measuredOnly: true, unit: 'stalk', pieceG: 15 },
  ),
};

function rawTermsWhere(cookOnly: boolean): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(RAW_INGREDIENTS)
      .filter(([, raw]) => (raw.cookOnly ?? false) === cookOnly)
      .flatMap(([id, raw]) => raw.terms.map((term) => [normaliseName(term), id] as const)),
  );
}

const RAW_TERMS = rawTermsWhere(false);
const COOK_TERMS = rawTermsWhere(true);

/**
 * The food group of the pot ingredients the catalogue knows. A group decides how a weight changes
 * in the pot, so a line only gets one when what it is isn't in doubt.
 */
const FOOD_GROUPS: Readonly<Record<string, IngredientGroup>> = {
  'ayam-seekor': 'meat',
  'minyak-masak': 'oil',
  santan: 'liquid',
  'susu-pekat': 'liquid',
  kentang: 'otherVeg',
  gula: 'other',
  'rempah-bawang': 'other',
};

/** Raw foods the catalogue lacks, by their whole name only ("sos ikan" is not a fish). */
const NAME_GROUPS: ReadonlyMap<string, IngredientGroup> = new Map(
  (
    [
      ['meat', ['daging', 'daging lembu', 'daging kambing', 'kambing', 'beef', 'mutton', 'lamb', 'meat']],
      ['fish', ['ikan', 'ikan kembung', 'ikan tenggiri', 'ikan merah', 'fish', 'udang', 'prawn', 'prawns', 'shrimp', 'sotong', 'squid']],
      ['leafyVeg', ['bayam', 'kangkung', 'sawi', 'kailan', 'spinach', 'kobis', 'cabbage']],
      ['otherVeg', ['carrot', 'carrots', 'lobak', 'lobak merah', 'tomato', 'tomatoes', 'terung', 'brinjal', 'bendi', 'kacang panjang', 'long beans']],
      ['liquid', ['stock', 'stok', 'air rebusan', 'coconut cream']],
      ['oil', ['ghee']],
    ] as const
  ).flatMap(([group, names]) => names.map((name) => [name, group] as const)),
);

/** Chicken cuts, bought by the piece with bone: their label on the pot and grams as sold (about 120 g a ketul). */
const CHICKEN_CUTS: ReadonlyMap<string, { label: string; grams: number }> = new Map([
  ['peha', { label: 'peha', grams: 200 }],
  ['paha', { label: 'peha', grams: 200 }],
  ['thigh', { label: 'peha', grams: 200 }],
  ['thighs', { label: 'peha', grams: 200 }],
  ['leg', { label: 'peha', grams: 200 }],
  ['legs', { label: 'peha', grams: 200 }],
  ['drumstick', { label: 'drumstick', grams: 110 }],
  ['drumsticks', { label: 'drumstick', grams: 110 }],
  ['dada', { label: 'dada', grams: 180 }],
  ['breast', { label: 'dada', grams: 180 }],
  ['breasts', { label: 'dada', grams: 180 }],
  ['sayap', { label: 'sayap', grams: 90 }],
  ['kepak', { label: 'kepak', grams: 90 }],
  ['wing', { label: 'sayap', grams: 90 }],
  ['wings', { label: 'sayap', grams: 90 }],
]);

const CHICKEN_WORDS = new Set(['ayam', 'chicken']);

/** Lines that only head a recipe or say how many it feeds ("Bahan-bahan", "Untuk 8 orang"). */
const HEADING_WORDS = new Set([
  'bahan',
  'ingredients',
  'ingredient',
  'resepi',
  'resipi',
  'recipe',
  'sukatan',
  'untuk',
  'for',
  'serves',
  'serving',
  'servings',
  'hidangan',
  'orang',
  'pax',
  'people',
  'persons',
  'person',
]);

/** A heading that starts the method: everything after it is steps, not ingredients ("Cara:", "Method"). */
const METHOD_WORDS = new Set(['cara', 'method', 'langkah', 'steps', 'directions', 'instructions']);
const METHOD_FILLERS = new Set(['masak', 'memasak', 'membuat', 'penyediaan', 'to', 'cook', 'make']);

/** Cooked-dish categories: a first line naming one with no amount is the recipe's title ("Kari ayam"). */
const DISH_CATEGORIES = new Set(['home', 'protein', 'gravy', 'soup', 'rice', 'noodles']);

/** Recipe words the catalogue's names and aliases don't cover (or mean something else on a menu). */
const RECIPE_TERMS: ReadonlyMap<string, RecipeTarget> = new Map<string, RecipeTarget>([
  ['ayam', { kind: 'food', id: POT_INGREDIENT_IDS.chicken }],
  ['chicken', { kind: 'food', id: POT_INGREDIENT_IDS.chicken }],
  ['oil', { kind: 'food', id: POT_INGREDIENT_IDS.oil }],
  ...AROMATIC_WORDS.map((w): [string, RecipeTarget] => [w, { kind: 'food', id: POT_INGREDIENT_IDS.aromatics }]),
  ['air', { kind: 'zero', name: 'Air' }],
  ['water', { kind: 'zero', name: 'Air' }],
  ['ais', { kind: 'zero', name: 'Ais' }],
  ['ice', { kind: 'zero', name: 'Ais' }],
  ['garam', { kind: 'zero', name: 'Garam' }],
  ['salt', { kind: 'zero', name: 'Garam' }],
]);

// A line read as water, ice or salt counts as nothing, where nobody can see what was lost. So these
// words claim a line only when the rest of it leaves them plain: "sotong air" is squid, not water.
// A line nothing claims becomes a rough guess, which says so on its row.

/** The words that count as nothing. */
const NOTHING_WORDS: ReadonlySet<string> = new Set(['air', 'water', 'ais', 'ice', 'garam', 'salt']);

/** What can sit beside water, ice or salt and leave it plain: how it is, how much, and measures the reader has no unit for. */
const PLAIN_WORDS: ReadonlySet<string> = new Set(
  [
    // How it is.
    'panas sejuk suam kuku hangat masak kosong paip tapis tawar minum biasa mendidih batu ketul ketulan hancur bersih halus kasar bukit',
    'iodin beriodin laut himalaya kiub serbuk kristal',
    'hot cold warm lukewarm boiled boiling plain normal tap filtered distilled drinking mineral iced cooled clean room temp temperature fresh',
    'cube cubes block blocks sea rock table cooking fine coarse crushed kosher black natural flakes crystal crystals powder powdered',
    'iodised iodized pink himalayan',
    // How much, and as you like.
    'secukup secukupnya rasa rasanya ikut mengikut selera citarasa sesuai suka kepekatan keperluan jika kalau perlu atau sahaja saja je jer',
    'sikit sedikit banyak lagi agak lebih kurang penuh separuh tambah secubit cubit genggam titik',
    'as per or so if only just need needed require required desired according accordingly adjust enough divided another half very roughly',
    'approximately approx some little more extra about around add added full taste bit pinch handful dash drop drops splash small big',
    // Measures.
    'gelas segelas glass glasses mangkuk semangkuk bowl bowls mug tumbler gayung camca jug jag teko botol bottle bottles periuk pot sudu',
    'spoon spoons spoonful cawan cup cups',
  ].flatMap((line) => line.split(' ')),
);

/** These start what something is for ("water to cook rice", "garam untuk perap ikan"). */
const PURPOSE_WORDS: ReadonlySet<string> = new Set(['for', 'untuk', 'utk', 'to', 'buat']);

/**
 * "salt to marinate 500 g fish": the only amount comes after "to", so what follows is going in too,
 * not just named as the purpose. "500 ml water to cook rice" has the water's own amount first.
 */
function amountOnlyAfter(tokens: readonly string[], word: string): boolean {
  const at = tokens.indexOf(word);
  if (at < 0) return false;
  const amountAtIndex = (i: number) => numberAt(tokens, i, false) !== undefined;
  return tokens.some((_, i) => i > at && amountAtIndex(i)) && !tokens.some((_, i) => i < at && amountAtIndex(i));
}

function isPlainNothing(words: readonly string[], tokens: readonly string[]): boolean {
  const purpose = words.findIndex((w, i) => PURPOSE_WORDS.has(w) && words.slice(0, i).some((v) => NOTHING_WORDS.has(v)));
  const marker = words[purpose];
  const name = marker === undefined || amountOnlyAfter(tokens, marker) ? words : words.slice(0, purpose);
  return name.every((w) => NOTHING_WORDS.has(w) || PLAIN_WORDS.has(w) || CONNECTORS.has(w) || NUMBER_WORDS[w] !== undefined);
}

/**
 * "Chicken stock", "air rebusan ayam": a liquid made from chicken, not a chicken. Only the words
 * right beside it count, as typed: in "stock 1 kg ayam" the chicken has its own weight.
 */
const BEFORE_CHICKEN_LIQUID: ReadonlySet<string> = new Set(['air', 'water', 'stock', 'stok', 'kaldu', 'broth', 'rebusan']);
const AFTER_CHICKEN_LIQUID: ReadonlySet<string> = new Set(['water', 'stock', 'stok', 'kaldu', 'broth']);

function isChickenLiquid(tokens: readonly string[]): boolean {
  return tokens.some(
    (w, i) => CHICKEN_WORDS.has(w) && (BEFORE_CHICKEN_LIQUID.has(tokens[i - 1] ?? '') || AFTER_CHICKEN_LIQUID.has(tokens[i + 1] ?? '')),
  );
}

/** The pot-ingredient entries (category 'other') by normalised name and alias. */
const INGREDIENT_TERMS: ReadonlyMap<string, string> = new Map(
  CATALOGUE_TERMS.filter((t) => byId(t.id)?.category === 'other').map((t) => [t.term, t.id] as const),
);

/** Every catalogue name and alias, first item in catalogue order. */
const FOOD_TERMS: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const t of CATALOGUE_TERMS) if (!map.has(t.term)) map.set(t.term, t.id);
  return map;
})();

/** One-word terms a typo may be one edit away from (recipe words and pot ingredients only: general foods are too many to guess at). */
const FUZZY_TERMS: readonly (readonly [term: string, target: RecipeTarget])[] = [
  // Never a word that counts as nothing: a typo must not take food out ("wafer" is one letter from "water").
  ...[...RECIPE_TERMS.entries()].filter(([term, target]) => !term.includes(' ') && target.kind !== 'zero'),
  ...[...INGREDIENT_TERMS.entries()]
    .filter(([term]) => !term.includes(' '))
    .map(([term, id]): [string, RecipeTarget] => [term, { kind: 'food', id }]),
  ...[...RAW_TERMS.entries()]
    .filter(([term]) => !term.includes(' '))
    .map(([term, id]): [string, RecipeTarget] => [term, { kind: 'raw', id }]),
];

const MIN_FUZZY_LENGTH = 5;

/** Real words one letter from a pot word: "bayam" (spinach) is not a mistyped "ayam". */
const NOT_TYPOS: ReadonlySet<string> = new Set(['bayam', 'gulai', 'gulab']);

/**
 * Words in the longest name or alias any lookup knows. A run of name words (tokenise's [a-z]+
 * tokens) normalises to exactly as many words, so longer runs can never match: exactMatch stops
 * there, which keeps a long pasted line quick.
 */
const MAX_TERM_WORDS = Math.max(
  1,
  ...[RECIPE_TERMS, INGREDIENT_TERMS, RAW_TERMS, FOOD_TERMS].flatMap((terms) => [...terms.keys()].map((term) => term.split(/\s+/).length)),
);

// ---------------------------------------------------------------------------
// Rough guesses for lines the catalogue doesn't know
// ---------------------------------------------------------------------------

/** About what mixed raw ingredients bring per gram (rice and flour ~3.6, meat ~2.5, vegetables ~0.3). */
const GUESS_KCAL_PER_G = 2;
const GUESS_KCAL_PER_PIECE = 100;
/** Counting words that hold less than a piece: a bunch of greens, a stalk, a leaf, an inch of root. */
const GUESS_KCAL_PER_COUNT: Partial<Record<RecipeUnit, number>> = { bunch: 50, stalk: 20, leaf: 1, inch: 5 };
const GUESS_KCAL_WHOLE = 300;
/** No amount at all: a modest line the user is asked to check. */
const GUESS_KCAL_DEFAULT = 150;
/** One guessed line never runs away with the pot. */
const GUESS_KCAL_MAX = 2000;
/** Protein / carbs / fat shares of a guess's kcal. */
const GUESS_SPLIT = { protein: 0.2, carbs: 0.45, fat: 0.35 } as const;

const DEFAULT_OIL_TBSP = 4;

/** The oil chips (S27, C39). */
export const OIL_TBSP_CHOICES = [2, 4, 6] as const;

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const VULGAR_FRACTIONS: Record<string, string> = { '½': ' 0.5', '¼': ' 0.25', '¾': ' 0.75', '⅓': ' 0.33', '⅔': ' 0.67' };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function roundMacros(m: Macros): Macros {
  return { kcal: Math.round(m.kcal), proteinG: round1(m.proteinG), carbsG: round1(m.carbsG), fatG: round1(m.fatG) };
}

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Lowercase words and numbers: "1½ Cawan" → ["1", "0.5", "cawan"], "500g" → ["500", "g"], "2-3" → ["2.5"]. */
function tokenise(text: string): string[] {
  let t = text.toLowerCase().replace(/[½¼¾⅓⅔]/g, (f) => VULGAR_FRACTIONS[f] ?? ' ');
  t = t.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  t = t.replace(/['’`]/g, '');
  t = t.replace(/(\d+)\s*[/⁄]\s*(\d+)/g, (whole, a: string, b: string) => {
    const top = Number(a);
    const bottom = Number(b);
    return bottom > 0 && top > 0 && top < bottom && bottom <= 10 ? ` ${Math.round((top / bottom) * 100) / 100} ` : whole;
  });
  t = t.replace(/(\d+(?:\.\d+)?)\s*(?:-|–|to|hingga)\s*(\d+(?:\.\d+)?)/g, (whole, a: string, b: string) => {
    const low = Number(a);
    const high = Number(b);
    return high > low ? ` ${(low + high) / 2} ` : whole;
  });
  t = t.replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2');
  return t.match(/\d+(?:\.\d+)?|[a-z]+/g) ?? [];
}

/** "2" → 2, "dua" → 2; undefined for anything else. */
function numberAt(tokens: readonly string[], index: number, allowArticles: boolean): number | undefined {
  const token = tokens[index];
  if (token === undefined) return undefined;
  if (/^\d/.test(token)) {
    const n = Number(token);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  if (allowArticles && ARTICLES.has(token)) return 1;
  return NUMBER_WORDS[token];
}

function unitAt(tokens: readonly string[], index: number): { unit: RecipeUnit; next: number } | undefined {
  for (const [words, unit] of UNIT_WORDS) {
    const parts = words.split(' ');
    if (parts.every((p, k) => tokens[index + k] === p)) return { unit, next: index + parts.length };
  }
  return undefined;
}

/** "seekor", "secawan", "sesudu": one of that unit. */
function seUnitAt(tokens: readonly string[], index: number): { unit: RecipeUnit; next: number } | undefined {
  const token = tokens[index];
  if (!token || !token.startsWith('se') || token.length < 5) return undefined;
  const rest = token.slice(2);
  const found = UNIT_WORDS.find(([words]) => words === rest);
  return found ? { unit: found[1], next: index + 1 } : undefined;
}

interface Amount {
  quantity: number;
  unit?: RecipeUnit;
  next: number;
}

/** A quantity (with its unit when one follows) starting at `index`. */
function amountAt(tokens: readonly string[], index: number, leading: boolean): Amount | undefined {
  const se = seUnitAt(tokens, index);
  if (se) return { quantity: 1, unit: se.unit, next: se.next };

  let quantity = numberAt(tokens, index, leading);
  if (quantity === undefined) return undefined;
  let next = index + 1;
  // "1 1/2" → 1.5; "dua setengah" → 2.5.
  const fraction = numberAt(tokens, next, false);
  if (fraction !== undefined && fraction < 1 && quantity >= 1) {
    quantity += fraction;
    next += 1;
  }
  while (FILLERS.has(tokens[next] ?? '') && unitAt(tokens, next + 1)) next += 1;
  const unit = unitAt(tokens, next);
  if (unit) return { quantity, unit: unit.unit, next: unit.next };
  return { quantity, next };
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

export interface RecipeLine {
  /** The line as typed, trimmed. */
  text: string;
  quantity?: number;
  unit?: RecipeUnit;
  /** What's left for the ingredient name, lowercase. */
  nameTokens: string[];
}

/** Words in a piece of text that could name something (not numbers or connecting words). */
function nameWords(text: string): string[] {
  return tokenise(text).filter((t) => !/^\d/.test(t) && !CONNECTORS.has(t));
}

/** "Bahan-bahan", "Untuk 8 orang", "Serves 8": a heading or a head count, never an ingredient. */
function isHeadingOnly(text: string): boolean {
  const words = nameWords(text);
  return words.length > 0 && words.every((w) => HEADING_WORDS.has(w));
}

/** "Cara:", "Cara memasak", "Method": the steps start here. */
function isMethodHeading(text: string): boolean {
  const words = nameWords(text);
  return words.some((w) => METHOD_WORDS.has(w)) && words.every((w) => METHOD_WORDS.has(w) || METHOD_FILLERS.has(w));
}

/** The first word of every unit ("sudu" for "sudu kecil"), for "Santan: 1 tin" and "1,5 kg". */
const UNIT_FIRST_WORDS: ReadonlySet<string> = new Set(UNIT_WORDS.map(([words]) => words.split(' ')[0] ?? words));

/**
 * One typed line with its colons resolved: "Kari ayam: 1 ekor ayam" drops the title before the
 * colon, "Santan: 1 tin" keeps the name with its amount, and "Cara: …" ends the ingredients (null).
 */
function resolveColons(line: string): string | null {
  const at = line.search(/(?<!\d):|:(?!\d)/);
  if (at < 0) return isMethodHeading(line) ? null : line;
  const head = line.slice(0, at);
  const rest = line.slice(at + 1);
  if (isMethodHeading(head)) return null;
  const headHasAmount = parseRecipeLine(head).quantity !== undefined;
  if (!rest.trim()) return headHasAmount ? head : '';
  // Only an amount after the colon: it belongs to the name before it.
  if (nameWords(rest).every((w) => UNIT_FIRST_WORDS.has(w))) return `${head} ${rest}`;
  const after = resolveColons(rest);
  if (after === null) return headHasAmount ? head : '';
  return headHasAmount ? `${head}\n${after}` : after;
}

/**
 * Splits a recipe into ingredient lines (commas, semicolons, new lines, "+", "&", "dan", "and",
 * full stops). Headings ("Bahan-bahan:", a title before a colon, "Untuk 8 orang") are dropped and
 * a method heading ("Cara:") ends the list. "1,5 kg" reads as 1.5 kg.
 */
export function splitRecipeLines(text: string): string[] {
  try {
    const source = text
      .replace(/(\d),(\d{3})(?!\d)/g, '$1$2')
      .replace(/(\d),(\d{1,2})(?!\d)(\s*)([a-z]+)/gi, (whole: string, a: string, b: string, gap: string, word: string) =>
        UNIT_FIRST_WORDS.has(word.toLowerCase()) ? `${a}.${b}${gap}${word}` : whole,
      );
    const lines: string[] = [];
    for (const typed of source.split(/[\n\r]+/)) {
      const resolved = resolveColons(typed);
      if (resolved === null) break;
      const parts = resolved
        .split(/[\n\r,;+&•·]+|\s+(?:dan|and)\s+|(?<!\d)\.|\.(?!\d)/i)
        .map((part) => part.replace(/^\s*[-*–]+\s*/, '').trim())
        .filter((part) => part.length > 0 && !isHeadingOnly(part));
      lines.push(...parts);
    }
    return lines;
  } catch {
    return [];
  }
}

/** Reads one line's quantity, unit and name ("4 sudu minyak", "minyak 4 sudu", "seekor ayam"). */
export function parseRecipeLine(text: string): RecipeLine {
  const tokens = tokenise(text);
  const line: RecipeLine = { text: text.trim(), nameTokens: tokens };

  const leading = amountAt(tokens, 0, true);
  if (leading) {
    let next = leading.next;
    while (FILLERS.has(tokens[next] ?? '')) next += 1;
    line.quantity = leading.quantity;
    if (leading.unit) line.unit = leading.unit;
    line.nameTokens = tokens.slice(next);
    return line;
  }

  const bare = unitAt(tokens, 0);
  if (bare && BARE_UNITS.has(bare.unit)) {
    let next = bare.next;
    while (FILLERS.has(tokens[next] ?? '')) next += 1;
    line.quantity = 1;
    line.unit = bare.unit;
    line.nameTokens = tokens.slice(next);
    return line;
  }

  // The amount after the name: "minyak 4 sudu", "ayam satu ekor".
  for (let i = 1; i < tokens.length; i += 1) {
    const trailing = amountAt(tokens, i, false);
    if (!trailing) continue;
    line.quantity = trailing.quantity;
    if (trailing.unit) line.unit = trailing.unit;
    line.nameTokens = [...tokens.slice(0, i), ...tokens.slice(trailing.next)].filter((t) => !FILLERS.has(t));
    return line;
  }
  return line;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Words that only describe an ingredient ("telur ayam", "bawang besar dihiris"); anything else next to a dish name means something else ("rendang paste"). */
const DESCRIPTORS = new Set([
  'ayam',
  'besar',
  'kecil',
  'segar',
  'fresh',
  'kampung',
  'potong',
  'dipotong',
  'hiris',
  'dihiris',
  'cincang',
  'dicincang',
  'kisar',
  'dikisar',
  'tumbuk',
  'ditumbuk',
  'sliced',
  'chopped',
  'diced',
  'minced',
  'mentah',
  'raw',
  'frozen',
  'beku',
  'sejuk',
  'putih',
  'biasa',
  'plain',
]);

/** Connecting words left over from a split ("and", "dan"), never a name on their own. */
const CONNECTORS = new Set(['and', 'dan', 'with', 'dengan', 'n', 'of', 'x', 'a', 'an']);

/** Preparation words on their own ("potong 8", "dihiris") name nothing. "ayam" alone still does. */
function isPrepOnly(words: readonly string[]): boolean {
  return words.every((w) => CONNECTORS.has(w) || (w !== 'ayam' && DESCRIPTORS.has(w)));
}

interface NameMatch {
  target: RecipeTarget;
  /** From the general catalogue (a dish or side), not a pot ingredient. */
  general: boolean;
}

function lookup(term: string): NameMatch | undefined {
  const recipe = RECIPE_TERMS.get(term);
  if (recipe) return { target: recipe, general: false };
  const ingredient = INGREDIENT_TERMS.get(term);
  if (ingredient) return { target: { kind: 'food', id: ingredient }, general: false };
  const raw = RAW_TERMS.get(term);
  if (raw) return { target: { kind: 'raw', id: raw }, general: false };
  const food = FOOD_TERMS.get(term);
  return food ? { target: { kind: 'food', id: food }, general: true } : undefined;
}

function isAromatics(target: RecipeTarget): boolean {
  return target.kind === 'food' && target.id === POT_INGREDIENT_IDS.aromatics;
}

/** The longest run of words that `accept` takes, leftmost first. */
function exactMatch(words: readonly string[], accept: (found: NameMatch, others: readonly string[]) => boolean): NameMatch | undefined {
  for (let length = Math.min(words.length, MAX_TERM_WORDS); length >= 1; length -= 1) {
    for (let start = 0; start + length <= words.length; start += 1) {
      const term = normaliseName(words.slice(start, start + length).join(' '));
      const found = term ? lookup(term) : undefined;
      if (found && accept(found, [...words.slice(0, start), ...words.slice(start + length)])) return found;
    }
  }
  return undefined;
}

/** Whether a pot word may claim the whole line (see the note above NOTHING_WORDS). */
function mayClaim(target: RecipeTarget, words: readonly string[], tokens: readonly string[]): boolean {
  if (target.kind === 'zero') return isPlainNothing(words, tokens);
  return !(target.kind === 'food' && target.id === POT_INGREDIENT_IDS.chicken && isChickenLiquid(tokens));
}

/**
 * The longest run of words that names something, leftmost first; then a one-letter typo of a
 * pot word. A dish from the general catalogue only counts when the other words just describe it.
 * With a bought amount ("1 ekor", "500 g", "1 tin") a raw pot ingredient on the line wins over a
 * cooked dish or the spice allowance ("Kari ayam 1 ekor ayam" is the chicken).
 */
function matchName(words: readonly string[], boughtAmount = false, tokens: readonly string[] = words): NameMatch | undefined {
  const claims = (found: NameMatch) => mayClaim(found.target, words, tokens);
  if (boughtAmount) {
    const raw = exactMatch(words, (found) => !found.general && !isAromatics(found.target) && claims(found));
    if (raw) return raw;
  }
  const exact = exactMatch(
    words,
    (found, others) => claims(found) && (!found.general || others.every((w) => DESCRIPTORS.has(w) || CONNECTORS.has(w))),
  );
  if (exact) return exact;
  for (const word of words) {
    if (word.length < MIN_FUZZY_LENGTH || NOT_TYPOS.has(word)) continue;
    const near = FUZZY_TERMS.find(([term]) => term.length >= 4 && editDistance(word, term, 1) <= 1);
    if (near && mayClaim(near[1], words, tokens)) return { target: near[1], general: false };
  }
  return undefined;
}

/** "2 peha ayam", "chicken wings": the cut, when the line names chicken and a cut of it. */
function chickenCutIn(words: readonly string[]): { label: string; grams: number } | undefined {
  if (!words.some((w) => CHICKEN_WORDS.has(w))) return undefined;
  for (const word of words) {
    const cut = CHICKEN_CUTS.get(word);
    if (cut) return cut;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Amounts → macros
// ---------------------------------------------------------------------------

/** Macros of ONE unit of an item: its "1 piece" / "1 tsp" choice, or its default divided by the count in its label ("4 tbsp" ÷ 4). */
function oneUnitOf(item: CatalogueItem): { macros: Macros; grams?: number } {
  const single = item.variants.find((v) => /^1\s/.test(v.label));
  if (single) return single.grams === undefined ? { macros: single.macros } : { macros: single.macros, grams: single.grams };
  const fallback = defaultVariantOf(item);
  const counted = /^(\d+(?:\.\d+)?)\s+(?!ml\b|g\b|kg\b|l\b)[a-z]/i.exec(fallback.label);
  const count = counted ? Number(counted[1]) : 1;
  const macros = count > 1 ? scaleMacros(fallback.macros, 1 / count) : fallback.macros;
  const grams = fallback.grams === undefined ? undefined : fallback.grams / count;
  return grams === undefined ? { macros } : { macros, grams };
}

/** Macros and grams of a reference portion, for scaling by weight. */
function referenceOf(item: CatalogueItem): { macros: Macros; grams: number } | undefined {
  const chosen = defaultVariantOf(item);
  if (chosen.grams) return { macros: chosen.macros, grams: chosen.grams };
  const weighed = item.variants.find((v) => (v.grams ?? 0) > 0);
  if (weighed?.grams) return { macros: weighed.macros, grams: weighed.grams };
  return undefined;
}

/** Grams for an amount, when the unit says (count units like biji don't). */
function gramsFor(quantity: number, unit: RecipeUnit | undefined, density: number, itemId?: string): number | undefined {
  switch (unit) {
    case 'g':
      return quantity;
    case 'kg':
      return quantity * 1000;
    case 'ml':
      return quantity * density;
    case 'l':
      return quantity * 1000 * density;
    case 'tbsp':
      return quantity * TBSP_ML * density;
    case 'tsp':
      return quantity * TSP_ML * density;
    case 'cup':
      return quantity * CUP_ML * density;
    case 'can':
      return quantity * CAN_G;
    case 'pack':
      return quantity * PACK_G;
    case 'senduk':
      return quantity * SENDUK_G;
    case 'clove':
      return quantity * CLOVE_G;
    case 'whole':
      return itemId === POT_INGREDIENT_IDS.chicken ? quantity * WHOLE_CHICKEN_G : undefined;
    default:
      return undefined;
  }
}

/** The unit a bare count means for an item ("3 kentang" → 3 biji, "santan" → 1 tin). */
function impliedUnit(item: CatalogueItem): RecipeUnit | undefined {
  switch (item.unit) {
    case 'a piece':
    case 'an egg':
      return 'piece';
    case 'a can':
      return 'can';
    case 'a whole chicken':
      return 'whole';
    case 'a tbsp':
      return 'tbsp';
    case 'a tsp':
      return 'tsp';
    case 'a senduk':
      return 'senduk';
    default:
      return undefined;
  }
}

/** 1 → "1", 0.5 → "½", 2.5 → "2½", 1.25 → "1¼", 0.3 → "0.3". */
export function quantityText(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  const whole = Math.floor(n);
  const rest = n - whole;
  const near = (x: number) => Math.abs(rest - x) < 0.02;
  const glyph = near(0.5) ? '½' : near(0.25) ? '¼' : near(0.75) ? '¾' : '';
  if (glyph) return whole === 0 ? glyph : `${fmtInt(whole)}${glyph}`;
  if (rest < 0.02) return fmtInt(whole);
  if (rest > 0.98) return fmtInt(whole + 1);
  return String(round1(n));
}

function amountText(quantity: number, unit: RecipeUnit | undefined, item?: CatalogueItem): string {
  if (unit) return `${quantityText(quantity)} ${UNIT_LABEL[unit]}`;
  if (!item) return quantityText(quantity);
  const word = item.unit.replace(/^an? /, '');
  if (quantity === 1) return `1 ${word}`;
  const plural = /(s|sh|ch)$/.test(word) ? (word === 'bungkus' ? word : `${word}es`) : word === 'senduk' ? word : `${word}s`;
  return `${quantityText(quantity)} ${plural}`;
}

function guessMacros(kcal: number): Macros {
  return roundMacros({
    kcal,
    proteinG: (kcal * GUESS_SPLIT.protein) / 4,
    carbsG: (kcal * GUESS_SPLIT.carbs) / 4,
    fatG: (kcal * GUESS_SPLIT.fat) / 9,
  });
}

const NO_MACROS: Macros = { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };

/** One tablespoon of oil in grams (the portion dictionary's density). */
export const OIL_GRAMS_PER_TBSP = 13.5;

/** The most one ingredient row can weigh: anything above is a slip of the finger. */
export const MAX_INGREDIENT_GRAMS = 100_000;

/**
 * A weight-based row's macros: per100g × grams ÷ 100, rounded like every recipe figure (whole
 * kcal, tenths of a gram). Zero while the weight is unknown.
 */
export function weighedMacros(per100g: Macros, grams: number | undefined): Macros {
  if (grams === undefined || !Number.isFinite(grams) || grams <= 0) return { ...NO_MACROS };
  return roundMacros(scaleMacros(per100g, grams / 100));
}

/** A weight as a weighed row's amount: "900 g", "1,200 g", "7.5 g". */
export function weightText(grams: number): string {
  return `${grams < 10 ? String(round1(grams)) : fmtInt(grams)} g`;
}

/** The row without anything that depends on a weight. */
function withoutWeight<T extends PotIngredient>(ingredient: T): T {
  const next = { ...ingredient };
  delete next.grams;
  delete next.per100g;
  delete next.gramsFrom;
  return next;
}

/** Whether this is the one allowance for a pot's spices, onion and garlic: a flavour, with no weight to speak of. */
export function isSpiceAllowance(ingredient: Pick<PotIngredient, 'name'>): boolean {
  return ingredient.name === RECIPE_NAMES[POT_INGREDIENT_IDS.aromatics];
}

/** One serving spoon of oil, from the catalogue's Cooking oil (480 kcal for 4 tbsp). */
function oilPerTbsp(): Macros {
  const oil = byId(POT_INGREDIENT_IDS.oil);
  return oil ? oneUnitOf(oil).macros : { kcal: 120, proteinG: 0, carbsG: 0, fatG: 13.5 };
}

function oilTbspFor(line: RecipeLine): number {
  const q = line.quantity;
  if (q === undefined) return DEFAULT_OIL_TBSP;
  const density = DENSITY[POT_INGREDIENT_IDS.oil] ?? 0.9;
  switch (line.unit) {
    case undefined:
    case 'tbsp':
    case 'piece':
    case 'whole':
      return q;
    case 'tsp':
      return q / 3;
    default: {
      const grams = gramsFor(q, line.unit, density) ?? q * TBSP_ML * density;
      return grams / (TBSP_ML * density);
    }
  }
}

/** A pot's oil line for a number of tablespoons (the 2 / 4 / 6 tbsp chips). */
export function oilIngredient(tbsp: number, id: string): PotIngredient {
  const safe = Number.isFinite(tbsp) && tbsp > 0 ? tbsp : DEFAULT_OIL_TBSP;
  return {
    id,
    name: RECIPE_NAMES[POT_INGREDIENT_IDS.oil] ?? 'Cooking oil',
    amount: `${quantityText(safe)} tbsp`,
    macros: roundMacros(scaleMacros(oilPerTbsp(), safe)),
    source: 'catalogue',
    isOil: true,
  };
}

/** Tablespoons on an oil line ("4 tbsp" → 4); undefined when the amount isn't in tablespoons. */
export function oilTbsp(ingredient: Pick<PotIngredient, 'amount' | 'isOil'>): number | undefined {
  if (!ingredient.isOil) return undefined;
  const line = parseRecipeLine(`${ingredient.amount} oil`);
  if (line.quantity === undefined || (line.unit !== undefined && line.unit !== 'tbsp')) return undefined;
  return line.quantity;
}

/** A line's weight and per-100 g values, set only where the weight is reliably known. */
interface Weighed {
  grams: number;
  per100g: Macros;
}

type Estimate = Omit<PotIngredient, 'id' | 'grams' | 'per100g' | 'gramsFrom'> & { target?: RecipeTarget; weighed?: Weighed };

/** The typed weight of a line in grams: only grams and kilograms say it outright. */
function typedGrams(line: RecipeLine): number | undefined {
  if (line.quantity === undefined || (line.unit !== 'g' && line.unit !== 'kg')) return undefined;
  return gramsFor(line.quantity, line.unit, 1);
}

/** `weighed` for a line whose grams are known and within reason, else nothing. */
function weighedFor(grams: number | undefined, per100g: Macros): { weighed?: Weighed } {
  return grams !== undefined && grams > 0 && grams <= MAX_INGREDIENT_GRAMS ? { weighed: { grams, per100g: { ...per100g } } } : {};
}

function groupFor(words: readonly string[]): { group?: IngredientGroup } {
  const group = NAME_GROUPS.get(words.filter((w) => !CONNECTORS.has(w)).join(' '));
  return group ? { group } : {};
}

/** A raw ingredient by weight, volume (its own density), pack or piece. */
function rawEstimate(raw: RawIngredient, line: RecipeLine, target: RecipeTarget, words: readonly string[] = []): Estimate {
  const quantity = line.quantity ?? raw.usual;
  const unit = line.unit ?? raw.unit;
  let grams: number;
  if (unit === 'pack' || unit === 'can' || unit === 'whole') grams = quantity * raw.packG;
  else if (COUNT_UNITS.has(unit)) grams = quantity * raw.pieceG;
  else if (unit === 'cup' && raw.cupGrams) grams = quantity * raw.cupGrams;
  else grams = gramsFor(quantity, unit, raw.density) ?? quantity * raw.pieceG;
  const label = raw.labels?.[unit] ?? UNIT_LABEL[unit];
  // Pieces and packs vary: only a typed weight (or a cup of raw rice) is a weight to rely on.
  const known =
    typedGrams(line) ??
    (raw.cupIsWeight && line.quantity !== undefined && unit === 'cup' ? grams : undefined) ??
    (raw.amountIsWeight && line.quantity !== undefined ? grams : undefined);
  const typed = words.filter((w) => !CONNECTORS.has(w)).join(' ');
  return {
    name: raw.typedName && typed ? sentenceCase(typed) : raw.name,
    amount: `${quantityText(quantity)} ${label}`,
    macros: roundMacros(scaleMacros(raw.per100g, grams / 100)),
    source: 'catalogue',
    target,
    group: raw.group,
    ...weighedFor(known, raw.per100g),
  };
}

/**
 * Chicken counted in pieces: "2 ketul", "ayam 8 potong", "2 peha ayam", "sayap ayam 10", or a
 * bare count of 2 or more ("ayam 8"). Each piece weighs as sold, with bone, at the whole bird's
 * kcal a gram. Undefined when the line means whole birds or a weight ("1 ekor", "500 g").
 */
function chickenPieces(item: CatalogueItem, line: RecipeLine, cut: { label: string; grams: number } | undefined, target: RecipeTarget): Estimate | undefined {
  const unit = line.unit;
  const counted = unit !== undefined && COUNT_UNITS.has(unit);
  const bare = unit === undefined && (cut !== undefined || (line.quantity !== undefined && line.quantity >= 2));
  if (!counted && !bare) return undefined;
  const reference = referenceOf(item);
  if (!reference) return undefined;
  const pieces = line.quantity ?? 1;
  const grams = pieces * (cut?.grams ?? CHICKEN_PIECE_G);
  return {
    name: RECIPE_NAMES[item.id] ?? item.name,
    amount: `${quantityText(pieces)} ${cut?.label ?? 'ketul'}`,
    macros: roundMacros(scaleMacros(reference.macros, grams / reference.grams)),
    source: item.source,
    target,
    group: 'meat',
  };
}

/** The raw ingredient only a cook reads, when the line's whole name is one of its terms ("2 cups rice"). */
function cookTargetFor(words: readonly string[], measured: boolean): NameMatch | undefined {
  const named = words.filter((w) => !CONNECTORS.has(w));
  // "minced garlic", "chopped shallots": the name without how it was cut, when the whole name isn't known.
  const bare = named.filter((w) => !DESCRIPTORS.has(w));
  for (const candidate of [named, bare]) {
    const id = COOK_TERMS.get(normaliseName(candidate.join(' ')));
    if (id && (measured || !RAW_INGREDIENTS[id]?.measuredOnly)) return { target: { kind: 'raw', id }, general: false };
  }
  return undefined;
}

/** The seasoning a row is, by its name, when its spoons and pieces are a weight (see seasoning). */
function seasoningNamed(name: string): RawIngredient | undefined {
  const match = cookTargetFor(parseRecipeLine(name).nameTokens, true);
  const raw = match?.target.kind === 'raw' ? RAW_INGREDIENTS[match.target.id] : undefined;
  return raw?.amountIsWeight ? raw : undefined;
}

/** Words that say only "oil" (or how it's used): such a line is plain Cooking oil. */
const PLAIN_OIL_WORDS: ReadonlySet<string> = new Set([
  'oil', 'oils', 'minyak', 'masak', 'cooking', 'sayur', 'vegetable', 'palm', 'sawit', 'goreng', 'menggoreng', 'frying', 'for', 'untuk',
  'sudu', 'spoon', 'spoons',
]);

/**
 * The name an oil line keeps when it names an oil of its own ("Sesame oil", "Minyak bijan"); the
 * kcal are the same, about 120 a tablespoon, but the pot should say what went in. Undefined for
 * plain oil.
 */
function oilNameFor(words: readonly string[]): string | undefined {
  const named = words.filter((w) => !CONNECTORS.has(w) && !DESCRIPTORS.has(w) && !UNIT_FIRST_WORDS.has(w));
  return named.some((w) => !PLAIN_OIL_WORDS.has(w)) ? sentenceCase(named.join(' ')) : undefined;
}

function oilPer100g(): Macros {
  return scaleMacros(oilPerTbsp(), 100 / OIL_GRAMS_PER_TBSP);
}

function estimateLine(line: RecipeLine, cook = false): Estimate | undefined {
  const words = line.nameTokens.filter((t) => !/^\d/.test(t));
  if (isPrepOnly(words)) return undefined;
  const cut = chickenCutIn(words);
  const match: NameMatch | undefined = cut
    ? { target: { kind: 'food', id: POT_INGREDIENT_IDS.chicken }, general: false }
    : ((cook ? cookTargetFor(words, line.quantity !== undefined) : undefined) ??
      matchName(words, line.unit !== undefined && RAW_UNITS.has(line.unit), tokenise(line.text)));
  const target = match?.target;
  const typedName = sentenceCase(words.join(' '));
  const quantity = line.quantity ?? 1;

  if (!target) {
    const grams = gramsFor(quantity, line.unit, 1);
    const perCount = line.unit ? GUESS_KCAL_PER_COUNT[line.unit] : undefined;
    let kcal: number;
    if (perCount !== undefined) kcal = quantity * perCount;
    else if (grams !== undefined) kcal = grams * GUESS_KCAL_PER_G;
    else if (line.unit === 'whole') kcal = quantity * GUESS_KCAL_WHOLE;
    else if (line.quantity !== undefined) kcal = quantity * GUESS_KCAL_PER_PIECE;
    else kcal = GUESS_KCAL_DEFAULT;
    return {
      name: typedName,
      amount: line.quantity === undefined ? '' : amountText(quantity, line.unit),
      macros: guessMacros(Math.min(GUESS_KCAL_MAX, Math.round(kcal))),
      source: 'aiGuess',
      roughGuess: true,
      ...groupFor(words),
      ...weighedFor(typedGrams(line), guessMacros(GUESS_KCAL_PER_G * 100)),
    };
  }

  if (target.kind === 'zero') {
    // Water's volume is its weight; salt and ice only weigh what's typed in grams.
    const measured = line.unit === 'g' || line.unit === 'kg' || line.unit === 'ml' || line.unit === 'l' || line.unit === 'cup';
    const grams = target.name === 'Air' && line.quantity !== undefined && measured ? gramsFor(line.quantity, line.unit, 1) : typedGrams(line);
    return {
      name: target.name,
      amount: line.quantity === undefined ? '' : amountText(quantity, line.unit),
      macros: { ...NO_MACROS },
      source: 'catalogue',
      target,
      group: target.name === 'Garam' ? 'other' : 'liquid',
      ...weighedFor(grams, NO_MACROS),
    };
  }

  if (target.kind === 'raw') {
    const raw = RAW_INGREDIENTS[target.id];
    return raw ? rawEstimate(raw, line, target, words) : undefined;
  }

  const item = byId(target.id);
  if (!item) return undefined;
  const name = RECIPE_NAMES[item.id] ?? item.name;
  // A cooked dish by the spoon or cup has no density to go on: say it's a guess.
  const source: SourceTag =
    match?.general && line.unit !== undefined && VOLUME_UNITS.has(line.unit) && DENSITY[item.id] === undefined ? 'aiGuess' : item.source;

  if (item.id === POT_INGREDIENT_IDS.chicken) {
    const pieces = chickenPieces(item, line, cut, target);
    if (pieces) return pieces;
  }
  if (item.id === POT_INGREDIENT_IDS.oil) {
    const tbsp = oilTbspFor(line);
    const oil = oilIngredient(tbsp, '');
    return {
      name: oilNameFor(words) ?? oil.name,
      amount: oil.amount,
      macros: oil.macros,
      source: oil.source,
      isOil: true,
      target,
      group: 'oil',
      // "Minyak" with no amount is an assumed 4 tbsp: not a weight anyone gave.
      ...weighedFor(line.quantity === undefined ? undefined : tbsp * OIL_GRAMS_PER_TBSP, oilPer100g()),
    };
  }
  if (item.id === POT_INGREDIENT_IDS.aromatics) {
    // One allowance for the pot's spices, onion and garlic, however they're listed.
    return { name, amount: line.text, macros: roundMacros(defaultVariantOf(item).macros), source, target, group: 'other' };
  }

  const unit = line.unit ?? impliedUnit(item);
  const density = DENSITY[item.id] ?? 1;
  const grams = gramsFor(quantity, unit, density, item.id);
  const reference = referenceOf(item);
  const one = oneUnitOf(item);
  const per = reference ?? (one.grams ? { macros: one.macros, grams: one.grams } : undefined);
  const group = FOOD_GROUPS[item.id];
  const described = { name, amount: amountText(quantity, unit, item), target, ...(group ? { group } : groupFor(words)) };
  if (grams !== undefined && per) {
    return {
      ...described,
      macros: roundMacros(scaleMacros(per.macros, grams / per.grams)),
      source,
      ...weighedFor(typedGrams(line), scaleMacros(per.macros, 100 / per.grams)),
    };
  }
  // A weight or volume of a dish with no known portion weight: "300 g" must not read as 300 portions.
  if (grams !== undefined && (unit === 'g' || unit === 'kg' || unit === 'ml' || unit === 'l')) {
    return {
      ...described,
      macros: guessMacros(Math.min(GUESS_KCAL_MAX, Math.round(grams * GUESS_KCAL_PER_G))),
      source: 'aiGuess',
      roughGuess: true,
      ...weighedFor(typedGrams(line), guessMacros(GUESS_KCAL_PER_G * 100)),
    };
  }
  return { ...described, macros: roundMacros(scaleMacros(one.macros, quantity)), source };
}

function toIngredient(estimate: Estimate, id: string, weights = false): PotIngredient {
  const ingredient: PotIngredient = { id, name: estimate.name, amount: estimate.amount, macros: estimate.macros, source: estimate.source };
  if (estimate.isOil) ingredient.isOil = true;
  if (!weights) return ingredient;
  if (estimate.group) ingredient.group = estimate.group;
  if (estimate.roughGuess) ingredient.roughGuess = true;
  if (estimate.weighed) {
    const grams = round1(estimate.weighed.grams);
    ingredient.grams = grams;
    ingredient.per100g = { ...estimate.weighed.per100g };
    ingredient.gramsFrom = 'typed';
    ingredient.macros = weighedMacros(ingredient.per100g, grams);
  }
  return ingredient;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface SplitOptions {
  /** Ids for the new ingredients; default "ing-1", "ing-2"… */
  makeId?: (index: number) => string;
  /** The pot's name: a first line that only repeats it is a title, not an ingredient. */
  title?: string;
  /**
   * Cooking a meal: also give rows their grams, per100g and group where reliably known, and read
   * raw rice and dhal as the raw foods.
   */
  weights?: boolean;
}

function sameTarget(a: RecipeTarget, b: RecipeTarget): boolean {
  if (a.kind === 'zero' || b.kind === 'zero') return a.kind === 'zero' && b.kind === 'zero' && a.name === b.name;
  return a.kind === b.kind && a.id === b.id;
}

/**
 * A first line with no amount that names the dish rather than an ingredient: the pot's name, a
 * cooked dish of two words or more ("Kari ayam", "Sayur lodeh"), or a pot ingredient a later line
 * gives an amount for ("Ayam masak merah" above "1 ekor ayam").
 */
function isTitleLine(first: RecipeLine, rest: readonly RecipeLine[], title: string | undefined): boolean {
  if (first.quantity !== undefined || rest.length === 0) return false;
  const named = normaliseName(first.text);
  if (title && named && named === normaliseName(title)) return true;
  const words = first.nameTokens.filter((t) => !/^\d/.test(t) && !CONNECTORS.has(t));
  if (chickenCutIn(words)) return false;
  const match = matchName(words);
  if (!match) return false;
  if (match.general) {
    const item = match.target.kind === 'food' ? byId(match.target.id) : undefined;
    return words.length >= 2 && item !== undefined && DISH_CATEGORIES.has(item.category);
  }
  if (isAromatics(match.target)) return false;
  return rest.some((line) => {
    if (line.quantity === undefined) return false;
    const later = matchName(
      line.nameTokens.filter((t) => !/^\d/.test(t)),
      line.unit !== undefined && RAW_UNITS.has(line.unit),
    );
    return later !== undefined && sameTarget(later.target, match.target);
  });
}

/**
 * Splits a typed recipe into pot ingredients. Oil lines merge into one `isOil` ingredient listed
 * last; spice, onion and garlic lines merge into one "Rempah and bawang" allowance. A title line
 * ("Kari ayam" above the ingredients) is skipped. Never throws.
 */
export function splitRecipe(text: string, opts: SplitOptions = {}): PotIngredient[] {
  try {
    const makeId = opts.makeId ?? ((index: number) => `ing-${index + 1}`);
    const rows: Estimate[] = [];
    let oilTbspTotal: number | undefined;
    // The merged oil line has a weight only when every oil line gave an amount.
    let oilAmountsGiven = true;
    // The oil's name: one particular oil keeps its name ("Sesame oil"); a mix is Cooking oil.
    const oilNames = new Set<string>();
    let aromatics: Estimate | undefined;

    const lines = splitRecipeLines(typeof text === 'string' ? text : '').map(parseRecipeLine);
    const [first, ...rest] = lines;
    const body = first && isTitleLine(first, rest, opts.title) ? rest : lines;

    for (const line of body) {
      const estimate = estimateLine(line, opts.weights);
      if (!estimate) continue;
      if (estimate.isOil) {
        if (line.quantity === undefined) oilAmountsGiven = false;
        oilNames.add(estimate.name);
        oilTbspTotal = (oilTbspTotal ?? 0) + (oilTbsp(estimate) ?? DEFAULT_OIL_TBSP);
        continue;
      }
      if (estimate.target?.kind === 'food' && estimate.target.id === POT_INGREDIENT_IDS.aromatics) {
        if (aromatics) {
          aromatics.amount = `${aromatics.amount}, ${estimate.amount}`;
          continue;
        }
        aromatics = estimate;
      }
      rows.push(estimate);
    }

    const ingredients = rows.map((row, index) => toIngredient(row, makeId(index), opts.weights));
    if (oilTbspTotal !== undefined) {
      const oil = oilIngredient(oilTbspTotal, makeId(ingredients.length));
      const [onlyName] = oilNames;
      if (oilNames.size === 1 && onlyName) oil.name = onlyName;
      if (opts.weights) {
        const weighed = oilAmountsGiven ? weighedFor(oilTbspTotal * OIL_GRAMS_PER_TBSP, oilPer100g()) : {};
        ingredients.push(toIngredient({ ...oil, group: 'oil', ...weighed }, oil.id, true));
      } else {
        ingredients.push(oil);
      }
    }
    return ingredients;
  } catch {
    return [];
  }
}

/** Words that only soften a typed weight ("about 500 g", "lebih kurang 1 kg"). */
const ROUGHLY_WORDS: ReadonlySet<string> = new Set(['about', 'around', 'approx', 'roughly', 'lebih', 'kurang', 'dalam', 'agak']);

/** A row as readTypedWeight needs it; `packGrams` is only on a cook's rows. */
type WeighedRow = PotIngredient & { packGrams?: number };

/**
 * The weight an amount typed on a weight-based row means, in grams, with the amount text to keep.
 * A bare number is grams (tablespoons on an oil row counted in spoons); a bare fraction is a share
 * of the pack. Undefined when the text isn't a weight ("5 biji"). `row` supplies what the units
 * mean: spoons only for oil, cups only for raw rice and liquids.
 */
function readTypedWeight(row: WeighedRow, amount: string): { grams: number; amount: string } | undefined {
  const text = amount.replace(/(\d),(\d{3})(?!\d)/g, '$1$2').replace(/(\d),(\d{1,2})(?!\d)/g, '$1.$2');
  const line = parseRecipeLine(text);
  const quantity = line.quantity;
  if (quantity === undefined || !(quantity > 0)) return undefined;
  const own = new Set(parseRecipeLine(row.name).nameTokens);
  // Anything else on the line ("2 x 500 g", "500 g left over") makes the weight unclear.
  if (line.nameTokens.some((t) => !ROUGHLY_WORDS.has(t) && !own.has(t) && !FILLERS.has(t))) return undefined;

  const isOil = row.isOil === true || row.group === 'oil';
  const spoons = (tbsp: number) => ({ grams: tbsp * OIL_GRAMS_PER_TBSP, amount: `${quantityText(tbsp)} tbsp` });
  const plain = (grams: number) => ({ grams, amount: weightText(grams) });
  // A sauce or spice row ("Chilli flakes") is weighed by its spoons and pieces, keeping the words typed.
  const seasoning = isOil ? undefined : seasoningNamed(row.name);
  if (seasoning && line.unit !== undefined && (VOLUME_UNITS.has(line.unit) || COUNT_UNITS.has(line.unit))) {
    const grams = COUNT_UNITS.has(line.unit) ? quantity * seasoning.pieceG : (gramsFor(quantity, line.unit, seasoning.density) ?? 0);
    return { grams, amount: `${quantityText(quantity)} ${UNIT_LABEL[line.unit]}` };
  }
  switch (line.unit) {
    case 'g':
    case 'kg':
      return plain(gramsFor(quantity, line.unit, 1) ?? 0);
    case 'ml':
    case 'l':
      return plain(gramsFor(quantity, line.unit, isOil ? OIL_GRAMS_PER_TBSP / TBSP_ML : 1) ?? 0);
    case 'tbsp':
      return isOil ? spoons(quantity) : undefined;
    case 'tsp':
      return isOil ? spoons(quantity / 3) : undefined;
    case 'cup':
      if (row.group === 'rawGrain') return plain(quantity * RICE_CUP_GRAMS);
      return row.group === 'liquid' ? plain(quantity * CUP_ML) : undefined;
    case undefined:
      if (isOil && /tbsp|sudu/i.test(row.amount)) return spoons(quantity);
      // "½" or "half" is never half a gram: it's half the pack, when there is one.
      if (quantity <= 1) return row.packGrams ? plain(quantity * row.packGrams) : undefined;
      return plain(quantity);
    default:
      return undefined;
  }
}

/** The row once its figure is no longer the reader's placeholder. */
function known<T extends PotIngredient>(ingredient: T): T {
  const next = { ...ingredient };
  delete next.roughGuess;
  return next;
}

/**
 * A weight-based row after its amount text changed: it rescales from its own per100g, so a label
 * or a correction holds. An empty amount leaves it waiting for a weight. Text that isn't a weight
 * ("1 ekor") is read by the catalogue when the row's values were only the catalogue's or a guess,
 * and the row stops being weight-based; otherwise it waits for a weight. Old grams never stay.
 */
function reweighIngredient<T extends PotIngredient>(ingredient: T & { per100g: Macros }, amount: string): T {
  const unknown = (): T => {
    const next: T = { ...ingredient, amount, macros: { ...NO_MACROS } };
    delete next.grams;
    delete next.gramsFrom;
    return next;
  };
  if (!amount) return unknown();
  const typed = readTypedWeight(ingredient, amount);
  if (typed) {
    const grams = round1(typed.grams);
    if (!(grams > 0) || grams > MAX_INGREDIENT_GRAMS) return unknown();
    return { ...ingredient, amount: typed.amount, grams, gramsFrom: 'typed', macros: weighedMacros(ingredient.per100g, grams) };
  }
  if (ingredient.source === 'aiGuess' || ingredient.source === 'catalogue') {
    const estimate = estimateLine(parseRecipeLine(`${amount} ${ingredient.name}`));
    if (estimate && estimate.source !== 'aiGuess' && !isSpiceAllowance(estimate)) {
      return known({ ...withoutWeight<T>(ingredient), amount, macros: estimate.macros, source: estimate.source });
    }
  }
  return unknown();
}

/**
 * Re-reads an ingredient after its amount was edited ("half ekor", "5 biji"), keeping its id,
 * name and oil flag. A weight-based row rescales from its per100g (reweighIngredient). For the
 * rest, a line the catalogue can't read keeps its kcal unless it was a guess, and any weight is
 * dropped: the new text no longer says it.
 */
export function reestimateIngredient<T extends PotIngredient>(ingredient: T, amount: string): T {
  try {
    const trimmed = amount.trim();
    if (ingredient.per100g) return reweighIngredient<T>({ ...ingredient, per100g: ingredient.per100g }, trimmed);
    const bare = withoutWeight<T>(ingredient);
    if (ingredient.isOil) {
      const tbsp = oilTbspFor(parseRecipeLine(`${trimmed} oil`));
      return known({ ...bare, ...oilIngredient(tbsp, ingredient.id), name: ingredient.name });
    }
    const estimate = estimateLine(parseRecipeLine(`${trimmed} ${ingredient.name}`));
    if (!estimate || (estimate.source === 'aiGuess' && ingredient.source !== 'aiGuess')) {
      return { ...bare, amount: trimmed };
    }
    if (estimate.target?.kind === 'food' && estimate.target.id === POT_INGREDIENT_IDS.aromatics) {
      return { ...bare, amount: trimmed };
    }
    const next: T = { ...bare, amount: trimmed, macros: estimate.macros, source: estimate.source };
    return estimate.roughGuess ? next : known(next);
  } catch {
    return { ...withoutWeight<T>(ingredient), amount };
  }
}

/** Reads one typed line as a new ingredient ("+ Add ingredient"); undefined when there's no name in it. */
export function ingredientFromText(text: string, id: string, opts: Pick<SplitOptions, 'weights'> = {}): PotIngredient | undefined {
  try {
    const estimate = estimateLine(parseRecipeLine(text), opts.weights);
    return estimate ? toIngredient(estimate, id, opts.weights) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sets an ingredient's kcal by hand: macros scale to match, and it's tagged as your correction.
 * On a weight-based row the per-100 g values change with it, so a later weight change keeps the
 * correction. A row still waiting for its weight has nothing to hang per-100 g values on: the
 * kcal becomes the row's own figure and it stops being weight-based.
 */
export function withIngredientKcal<T extends PotIngredient>(ingredient: T, kcal: number): T {
  const target = Number.isFinite(kcal) ? Math.max(0, Math.round(kcal)) : ingredient.macros.kcal;
  /** `from` scaled so its kcal is the target; a guess's split when it has no kcal to scale from. */
  const toTarget = (from: Macros): Macros => ({
    ...(from.kcal > 0 ? scaleMacros(from, target / from.kcal) : guessMacros(target)),
    kcal: target,
  });
  const { per100g, grams } = ingredient;
  if (per100g && grams !== undefined && grams > 0) {
    // Unrounded, so the figure typed comes back exactly at this weight and scales fairly to others.
    const next = scaleMacros(toTarget(scaleMacros(per100g, grams / 100)), 100 / grams);
    return known({ ...ingredient, per100g: next, macros: weighedMacros(next, grams), source: 'yourCorrection' });
  }
  if (per100g) {
    return known({ ...withoutWeight<T>(ingredient), macros: roundMacros(toTarget(per100g)), source: 'yourCorrection' });
  }
  return known({ ...ingredient, macros: roundMacros(toTarget(ingredient.macros)), source: 'yourCorrection' });
}

/** The whole pot. */
export function recipeTotal(ingredients: readonly Pick<PotIngredient, 'macros'>[]): Macros {
  return sumMacros(ingredients.map((i) => i.macros));
}

/** kcal in one serving (the whole pot ÷ servings); 0 when there are no servings. */
export function kcalPerServing(ingredients: readonly Pick<PotIngredient, 'macros'>[], servings: number): number {
  if (!Number.isFinite(servings) || servings <= 0) return 0;
  return recipeTotal(ingredients).kcal / servings;
}
