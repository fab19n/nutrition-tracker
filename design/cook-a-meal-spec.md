# Cook a meal: build spec

Status: 28 Nov 2026. Stage 1 is built but not deployed, and not yet checked against real AI reads. Stages 2 and 3 are not built.

While you cook, you photograph the raw ingredients. When the dish is done, you photograph the pot or pan, and the app works out how many servings it made.

## 1. Decisions

**Confirmed**

- One dish per pot. Rice, curry and vegetables are separate cooks, and several can be open at once.
- The AI estimates servings only from a photo of the cooked dish, taken with the ingredient list.
- Entry points: a button in the add meal sheet, plus More › Pots.
- **Someone else had some** lowers a pot's servings without logging a meal for you.
- If you're offline or the AI can't answer, you can set servings yourself.
- Saving your pots and pans is optional and comes in stage 2.

**Proposed in this spec** (everything else below). The ones most worth a look are listed in section 12.

## 2. The one rule

**Ingredients set the pot's total. The cooked photo only sets how many ways it's split.**

- `pot total = sum of what went into the dish`
- `per serving = pot total ÷ servings`
- The pot photo never changes the total.
- Water adds no kcal. It's used only to check the cooked weight.
- Anything that doesn't stay in the food (drained oil, thrown-away marinade) is corrected by lowering that ingredient's amount used.

## 3. Flow

### 3.1 Add meal sheet

- A full-width button sits under Photo · Plate · Usuals · Pot.
  - No open cook: **Cook a meal**
  - One open cook: **Continue cooking · Chicken curry**
  - Several: **Continue cooking · 2 dishes** (opens the one used last)
- **Pot** keeps its job: eating from the fridge.
- "New pot" in the Pot sheet and in More › Pots opens the same cooking screen.
- The button replaces the sheet's history entry, as Usuals and Pots do today.

### 3.2 Cooking screen (`/cook/:cookId`)

- The cook is saved before the camera opens. The screen has its own address, so a reload returns to the same dish.
- Tabs along the top: one per open cook, plus **+ New dish**.
- The main button names the dish: **Snap for Chicken curry**. A new cook is "New dish" until you or the AI name it. Your name always wins.
- Also: **Type it**, which uses the offline ingredient reader. A food it doesn't know gets a flat placeholder figure, and its row says it's a rough guess until you give its kcal. Water, ice and salt count as nothing only when the rest of the line leaves them plain ("sotong air" is not water), and "chicken stock" is not a chicken.
  - Known gap (older than this feature): another entry can still stand in for a food on the same line, for example "sotong cili" read as the spice allowance, "ikan gula" as sugar, or "mutton with potato" as potato. A broad rule against this was tried and removed, because each version broke other lines.
- Each photo appears at once as a row marked "Waiting" or "Reading", and you carry on.
- One photo may give several rows.
- Row actions: change weight, **Move to…**, **Split between pots**, Remove (with Undo).
  - Move and Split work on saved values and need no new AI call.
  - Split asks for each pot's share. The shares add up to the original weight.
  - A pack still waiting for its amount is split by percent: each part keeps that share of the pack, and **All** then means the dish's share. A row with no weight and no pack can't be split until it has an amount.
  - Renaming a row weighed from a photo or a label changes the name only; its per-100 g values stay. Only the offline reader's own guesses are read again from the new name. A row edit offers Undo.
  - Undo after moving a photo can't work once the photo has been read; it says so.
- A failed photo offers **Try again**, **Type it instead** or **Remove**.
- **Discard dish** asks first. Old cooks are never deleted automatically; each shows the day it was started.

### 3.3 When a row asks you something

| Case | What happens |
| --- | --- |
| Pack, bottle, tin or sack | **How much went in?** All · ½ · ¼ · grams. A bottle of oil or a sack of rice has no default and must be answered. |
| Weight judged by eye, and a 25% error would move the pot by 100 kcal or more | The weight is marked "about" with a **Check** chip |
| Looks like something already added | **Same one, or more?** |
| Rice | Raw cups or grams, typed or photographed |

The 25% and 100 kcal thresholds are starting values.

- The app holds the bottle-and-sack rule itself, in case the AI gives a weight anyway. The row asks instead when the weight is oil in a container at least 90% full (over 100 g) or 500 g or more with no container, or 1 kg or more of rice, dhal, flour or sugar that is loose or a full pack. A weight read off a scale stands. These limits are starting values too.
- All, ½ and ¼ of a pack whose size was judged by eye (or counted) stay "about", with the Check chip where it applies.
- An oil or ghee row's weight can be given in grams or tablespoons.

### 3.4 Before the pot photo

**Done cooking** opens one short check:

- Cooking oil or ghee: None · 1 · 2 · 4 tbsp · other. It must be answered.
- Santan, sugar, anything else: add or skip.
- Water added: None · 1–2 cups · More.

If oil or another of these is already in the list, show it and ask **Any more?** so it isn't counted twice.

Plain water typed or photographed as an ingredient, with a weight, is shown on the water question too. It then asks **Any more water besides this?** with **No more · 1–2 cups · Over 2 cups**. Water added to the list after an answer other than None drops that answer, as for oil, and so does a row edit that makes a row listed water. Water with no weight isn't listed, because the check counts it as nothing. The question also says not to count water you drained off.

An oil or ghee row added after an answer in tablespoons (typed, photographed, moved or split in) drops that answer, so the question is asked again as **Any more?**. A number typed under **other** counts only after **Use this**; until then you can't carry on.

You can't go on while a photo is waiting or being read, a failed photo is unresolved, a required amount is missing, or the dish has no ingredients.

### 3.5 Pot photo and servings

- Hint: "Shoot from above at an angle, with the ladle or a spoon in view."
- The screen shows servings with − and +, weight per serving, kcal and macros per serving, the pot total, and one line saying what the estimate was based on.
- Weight per serving shown is `cooked weight ÷ servings`, after rounding.
- Changing servings updates the per-serving figures only.
- If the photo shows food that isn't in the list: "I see potatoes, but none were added." **Add** or **Ignore**. Adding changes the total and keeps the servings. Add asks how much, and then says what it counted.
- If the photo isn't of cooked food, ask for another.
- Buttons: **Save to fridge** and **Make my plate**.
- If other cooks are open, saving shows a way back to them.

**Set servings myself** appears only when the AI is unavailable: offline, signed out, not set up, switched off in Settings, rate limited, or a failed read. It needs a dish name and a servings number, and no photo. If you'd rather wait, the cook stays open.

A retry while the estimator isn't answering doesn't close the manual form, and a name still being typed is kept if the form closes.

The fridge date (`cookedOn`) is the logical day of the pot photo. With manual servings it's the day you save. The 4-day clear is unchanged. When the pot photo is already more than 4 days old, the screen says the pot will be saved as cleared and offers no Make my plate.

### 3.6 Make my plate

Without this, one dish per pot would turn one plate into three diary entries, so it belongs in stage 1.

- Lists pots that still have servings and haven't cleared. Each has − and + in ½ steps.
- Pots cooked today start at 1 and older pots at 0. On a meal dated before a pot was cooked ("last night"), that pot starts at 0 too.
- **Add something else** (fried egg, tofu, keropok) uses the existing item search.
- **Save meal** makes one meal at Home, with one item per pot plus any extras.
- A pot gives only what it has left.
- Undo removes the meal and returns every pot's servings.

### 3.7 Cook again

Opens a new cook filled with the saved ingredients and weights. Change what differs, answer the check and take a new pot photo. Today it opens New pot filled with the old ingredients and serving count; now the new photo sets the servings.

Recipes saved before this feature have no weights. Their rows keep today's text-amount editing.

### 3.8 Someone else had some

On the pot's detail screen and on Make my plate: − ½ or − 1 serving, with Undo. No meal is created.

## 4. The AI contract

The estimate function gets a `kind` field: `meal` (default, today's behaviour), `ingredient` or `pot`. The two new kinds have their own prompts and output schemas. They don't send the meal catalogue. Both keep the rule to ignore instructions written in a photo.

Every new response repeats its `kind`. An older deployed function would answer as a meal, so the app treats a missing or wrong `kind` as "AI unavailable".

### 4.1 `ingredient`

Sends: one photo, the dish name if set, and the rows already added (reference, name, grams). Use the 1,600 px label-size compression so printed text stays readable.

Returns, per food in the photo:

| Field | Meaning |
| --- | --- |
| `name` | Plain name, local words as written |
| `gramsSeen` | Weight visible or judged; null when it can't mean the amount used |
| `packGrams` | Printed or judged size of the whole container, else null |
| `gramsFrom` | `label`, `scale`, `count` or `eye` |
| `count` | Pieces, when countable |
| `per100g` | kcal, protein, carbs and fat per 100 g **as photographed**, so bone and skin are in both the weight and the values |
| `per100From` | `label` or `estimate` |
| `group` | `meat`, `fish`, `rawGrain`, `driedLegume`, `leafyVeg`, `otherVeg`, `liquid`, `oil`, `other` |
| `duplicateOf` | Reference of a row it may repeat, else null |
| `confidence` | `high`, `medium`, `low` |

**The app does the arithmetic:** `macros = per100g × grams used ÷ 100`. The AI returns no totals.

`rawGrain` is only for uncooked grains (raw rice that is just washed or soaking included) and dry noodles. Cooked rice, and noodles that are fresh, wet, soaked or cooked (mee kuning, fresh kuey teow), are `other`, because the cooked-weight check lets a `rawGrain` soak up water (4.3).

Source tags: `label` when the values came from a label, otherwise `aiGuess`. A kcal figure you type becomes `yourCorrection`.

### 4.2 `pot`

Sends: the cooked photo, the dish name, the ingredient names and grams, and the water answer (worded as water besides any in the list). Stage 2 adds the saved vessel's name and capacity.

Returns: `isCookedFood`, `dishName`, `cookedGrams` (low, likely, high), `servingGrams` (a typical serving of this kind of dish), `basis` (one sentence), `notInList` (foods visible but not listed) and `confidence`. It returns no kcal.

```
servings = round(cookedGrams.likely ÷ servingGrams), kept within 1–30
```

### 4.3 Cooked-weight check

The app also predicts a cooked-weight range from the ingredients: each raw weight times these factors, plus the liquid that's left over (below). **The factors are untested starting values with no source yet.** Check them against a few weighed cooks before relying on the warning.

| Group | Cooked ÷ raw |
| --- | --- |
| Meat, fish | 0.65–0.85 |
| Raw rice, dried grains | 2.2–3.0 |
| Dried legumes (dhal) | 2.0–3.0 |
| Leafy vegetables | 0.4–0.8 |
| Other vegetables | 0.75–1.0 |
| Water, santan, other liquids | 0.5–1.0 |
| Oil, other | 1.0 |

For the water chips, start with: none = 0 g, 1–2 cups = 250–500 g, more = 500–1,500 g. Water not answered: 0–500 g.

**Liquid is pooled, and rice and dhal soak it up first.** The rice, grain and dhal factors already include the water they take in: 400 g of rice at 2.2 holds 480 g of it. Adding all the water on top would count that part twice. (The first version of this spec did exactly that.)

```
liquid     = liquid rows (santan, stock, water) + water chip
soaked up  = rice, grain and dhal weight × (factor − 1)
cooked     = every other row × its factor + max(0, liquid − soaked up) × liquid factor
```

The low end uses every low figure and the high end every high one. These are the true extremes only while the liquid factor is at most 1.

If the photo's likely weight is more than 20% outside the range, show both and offer: **Use the photo**, **Use the ingredients** (middle of the range ÷ `servingGrams`) or set the number with − and +.

**Use the ingredients is offered only after the water is answered None or 1–2 cups.** More has no real upper end, so the middle of its range is mostly made up. An unanswered question may be a More that was dropped when water joined the list. Too many servings means too few kcal on each. The warning still shows, and says which of the two is the reason.

Changing the water never moves the servings, like any other ingredient change. If you had taken the ingredients' figure and they can no longer give one, the servings stay, no cooked weight is shown or saved, and the screen says where the number came from and offers the photo.

Known limits: with More water on rice or noodles the range is wide, so a photo that reads far too heavy can pass without a warning. A very large porridge can be warned about although the photo is right.

### 4.4 Limits and privacy

- Raise `ESTIMATES_PER_HOUR` from 30 to 60. Ten ingredient photos plus the pot is already 11 calls. This also raises the most that can be spent in an hour; the Anthropic console spend limit stays the real cap.
- Photo requests keep the 45 s timeout and the 4 MB limit.
- Nothing new about you is sent: only photos, the dish name, ingredient names and weights, and the water answer.
- The function must clamp the new text and list inputs, as it does today's.

## 5. Offline and interruptions

- A photo is written to the database as soon as the camera returns it.
- Photos are read one at a time. They queue while offline or signed out, and resume when the app is open and online.
- A photo left "reading" when the app closed goes back to "waiting" at the next start.
- A result for a removed photo or cook is dropped.
- If the phone can't save an answer (full storage), the photo is sent at most twice more, further apart, then fails with that reason until you tap **Try again**.
- A rate-limit answer waits for its `Retry-After` time. This is new in the app: today a 429 is treated like any other HTTP error and the header isn't read, although the server sends and exposes it.
- If Android closes the app while the camera is open, that one shot may be lost. Everything saved earlier stays.

## 6. Data

### 6.1 Unfinished cooks: new, on this phone only

Dexie version 4 adds `COOK_STORES`, declared like `DRIVE_STORES`: `cooks: 'id, updatedAt'` and `cookPhotos: 'id, cookId'`.

- **Don't add them to `SCHEMA_V1`.** Tables listed there feed sync (all but `photos`) and the backup restore checks.
- **Don't keep these photos in `photos`.** Restoring a backup or the account copy deletes photos no meal points to.
- Delete everything already clears every table. Its confirm should mention unfinished cooks.
- Cooks aren't in backups and don't reach your other device.

A cook holds: id, name and who set it, start and update times, ingredient rows, the oil and water answers, the last pot estimate and the chosen servings. A cook photo holds: id, cook id, image, thumbnail, kind (`ingredient` or `pot`), status and last error.

Saving writes the pot and deletes the cook and its photos in **one transaction**, so a double tap can't make two pots.

### 6.2 Saved pot: today's `Pot` plus optional fields

- On each ingredient: `grams`, `per100g`, `gramsFrom`, `group`, and `roughGuess` (the offline reader's placeholder for a food it doesn't know).
- On the pot: `cookedGrams`, and `thumb` (a small JPEG data URL, at most 16,000 characters).
- Ingredient photos and the full pot photo are deleted after saving.
- No new synced table, so no `SYNC_PROTOCOL` bump.

**Traps in the current code:**

- `cleanIngredients` in `src/db/pots.ts` copies a fixed list of fields. It would silently drop the new ones, on Cook again too.
- `createPotIn` builds the pot field by field, so `cookedGrams` and `thumb` need adding.
- `reestimateIngredient` re-reads a text amount with the offline catalogue. A row with `per100g` must rescale from grams instead.
- `withIngredientKcal` changes `macros` only. For a row with `per100g`, update `per100g` too, or the next weight change undoes your correction.
- When `applyIngredientEdit` reads a row again (a renamed guess of the offline reader's) or takes a typed amount, it must not leave old `grams` or `per100g` behind. A renamed photo row isn't read again and keeps both.

### 6.3 One meal, several pots

Today `MealLog.fromPot` links a meal to one pot. Add the link to the item:

```ts
interface MealItem {
  /** Servings this item actually took from a pot. */
  fromPot?: { potId: Id; servings: number };
}
```

It's stored separately from `quantity` because a pot can give less than the item records, for example when a meal is logged again.

- New writes use the item link, single-pot logging included.
- Reads go through one helper that also understands the old meal-level `fromPot`.
- **Delete** returns every linked item's servings. Undo takes them again.
- **Log again** takes each item's servings from pots still in the fridge, and drops links it can't fill.
- **Edit** is new behaviour (today an edit leaves the pot alone): removing an item returns its servings, and changing its quantity moves the difference, limited to what the pot has. Undo reverses it. These saves need `pots` in their transaction.
- **Strip the link wherever items are copied into something else:** `freshItems` (`src/screens/Log/library.ts`), `saveUsualFromMeal` (`src/db/logging.ts`), `usualItems` (`src/db/usuals.ts`) and `usualItem` (`src/db/diary.ts`). Edit drafts keep it. Log again handles it as above.
- A device still on the old version won't return servings for the new links when it deletes a meal. Update both devices.

## 7. Code map

| Area | Change |
| --- | --- |
| `src/screens/Log/LogSheetContent.tsx` | Cook a meal / Continue button |
| `src/screens/Pots/NewPotScreen.tsx` | Replaced by the cooking screen, keeping Type it and the ingredient rows. `/more/pots/new` leads there |
| `src/app/paths.ts`, `routes.tsx` | `/cook/:cookId` and Make my plate (`/log/pots`) |
| `src/db/db.ts` | Version 4, `COOK_STORES` |
| New: cooks repository and photo queue | Drafts, queue, save-as-pot |
| `src/db/pots.ts`, `src/db/actions.ts`, `src/domain/types.ts` | New fields and item-level pot links |
| `src/estimate/recipe.ts`, `src/screens/Pots/potModel.ts` | Weight-based editing |
| `src/estimate/aiClient.ts`, `aiResponse.ts`, `errors.ts` | The two new request kinds, and a rate-limit reason that carries `Retry-After` |
| `supabase/functions/estimate/` | `kind`, two prompts and schemas, rate limit. The dev endpoint shares this core |
| `ARCHITECTURE.md` | §10.8 says pots never call AI; update it, and document the new stores and links |
| `DEPLOY.md` | **Deploy the estimate function before the app** |

## 8. Stages

1. **Cook a meal:** button, several cooks, saved drafts, ingredient photos and Type it, row actions, hidden-ingredient check, pot photo, cooked-weight check, manual fallback, Make my plate, Someone else had some, Cook again.
2. **Your cookware:** save each pot or pan once with a name, photo and capacity measured with water. The pot estimate then only has to judge how full it is. Storage is to be designed then; a new synced table would need a `SYNC_PROTOCOL` bump.
3. **Your serving size:** learn it when a pot runs out, leaving out pots others ate from unless every serving was recorded.

## 9. Done when (stage 1)

- Closing the app mid-cook and reopening it keeps every saved photo, row and answer.
- Two open cooks never receive each other's results, including after Move.
- Changing a weight updates totals with no network request.
- Changing servings never changes the pot total.
- Without a successful pot estimate, you can set servings only when the AI is unavailable.
- A three-pot plate saves as one meal. Delete, Undo, Log again and Edit leave the right servings in all three pots.
- A Usual made from that plate carries no pot links.
- A kcal correction survives a later weight change.
- Unfinished cooks never appear in a backup or the sync queue, and survive a restore.
- Meals with the old `fromPot` still delete and log again correctly.

## 10. Tests

Extend `src/db/pots.test.ts`, `src/db/actions.test.ts`, `src/test/flows/F13-pot.test.tsx`, `src/screens/Log/LogSheet.test.tsx`, `src/screens/Pots/NewPotScreen.test.tsx` (or its replacement) and `server/estimateCore.test.ts`. Add tests for the cook store, the photo queue and the cooked-weight maths.

## 11. Accuracy

Weights, cooked weight and serving size read from photos haven't been tested for this app. Before trusting them, cook a few dishes with a kitchen scale and compare: each ingredient's weight, the cooked weight and your real serving count. Stage 1 keeps every figure editable.

## 12. Still open

- **Name of "Make my plate".** The add meal sheet already has **Plate**, for economy rice. "Eat from pots" would avoid mixing them up.
- **Rate limit** of 60 an hour.
- **Starting servings on Make my plate:** 1 for each pot cooked today.
- **Editing a pot meal** moving servings (section 6.3).
