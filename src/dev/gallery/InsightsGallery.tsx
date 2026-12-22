import { useState, type CSSProperties, type ReactNode } from 'react';
import { DishCheckRow } from '@/components/DishCheckRow/DishCheckRow';
import { EvidenceList, type EvidenceItem } from '@/components/EvidenceList/EvidenceList';
import { InsightCard } from '@/components/InsightCard/InsightCard';
import { RecurringList } from '@/components/RecurringRow/RecurringRow';
import { GoalDateCard } from '@/components/GoalDateCard/GoalDateCard';
import { CompareCard, type CompareCardProps } from '@/components/CompareCard/CompareCard';
import { MenuDishRow } from '@/components/MenuDishRow/MenuDishRow';
import { SuggestionCard, SurpriseCard } from '@/components/SuggestionCard/SuggestionCard';
import { TargetSuggestionCard, type TargetSuggestionCardProps } from '@/components/TargetSuggestionCard/TargetSuggestionCard';

// ---------------------------------------------------------------------------
// Sample data (design_handoff.md §9.7, §9.8)
// ---------------------------------------------------------------------------

const noop = () => {};

const DRINKS = {
  headline: 'Drinks were 17% of your calories',
  evidence: 'Teh tarik 8 times, milo ais 3 times, ~2,200 kcal.',
  linkLabel: 'See 11 drinks',
  tryText: 'kurang manis for half of them, about 300 kcal a week less',
  meta: 'Based on 7 days',
};

const NASI_KANDAR = {
  headline: 'Nasi kandar nights cost the most',
  evidence: '4 visits, ~950 kcal each vs 640 elsewhere.',
  linkLabel: 'See 4 visits',
  tryText: 'half rice there, or kuah sikit',
  meta: 'Based on 4 visits',
};

const LONG_DAYS = {
  headline: 'Long eating days ran higher',
  evidence: 'Days over 13 hours averaged +350 kcal.',
  linkLabel: 'See 3 days',
  tryText: 'an earlier first meal on WFH days',
  meta: 'Early read · based on 9 days',
};

/** S37 sample (handoff S37): ~2,100 maintenance, 1,800 → 1,550 at 0.5 kg a week, or 1,825 at 0.25. */
const TARGET: TargetSuggestionCardProps = {
  meta: 'Based on 4 weeks',
  headline: 'Your real maintenance looks like ~2,100, not 2,350',
  working: 'You logged ~1,820 a day, and your trend dropped 0.25 kg a week.',
  currentKcal: '1,800',
  suggestedKcal: '1,550',
  targetNote: 'At your 0.5 kg a week pace, never below your 1,400 minimum.',
  startsNote: 'Starts tomorrow (Sat) if you approve.',
  onApprove: noop,
};

const TARGET_FULL: Partial<TargetSuggestionCardProps> = {
  variant: 'full',
  workingRows: [
    { label: 'Logged', value: '~1,820 a day' },
    { label: 'Trend', value: '−0.25 kg a week ≈ +275 a day' },
    { label: 'Maintenance', value: '~2,100 a day', strong: true },
  ],
  basis: 'From 28 complete days, Mon 28 Sep to Sun 25 Oct. Days with a guess, not counted or not confirmed are left out. Checked again on Mon 2 Nov.',
  startsNote: 'Starts tomorrow (Sat). Today and earlier days keep their target.',
  weekLine: 'This week: 5 days at 1,800 + 2 days at 1,550 = 12,100 kcal',
};

const EVIDENCE_ITEMS: EvidenceItem[] = [
  { id: 'e1', dayLabel: 'Mon 5 Oct', slotLabel: 'Breakfast', timeLabel: '9:30am', name: 'Teh tarik · Kurang', kcalLabel: '~140' },
  { id: 'e2', dayLabel: 'Tue 6 Oct', slotLabel: 'Breakfast', timeLabel: '8:40am', name: 'Teh tarik · Normal', kcalLabel: '~200' },
  { id: 'e3', dayLabel: 'Sat 10 Oct', slotLabel: 'Breakfast', timeLabel: '10:30am', name: 'Milo ais · Normal', kcalLabel: '~250' },
  { id: 'e4', dayLabel: 'Sat 10 Oct', slotLabel: 'Dinner', timeLabel: '7:45pm', placeName: 'Medan selera nearby', name: 'Milo ais · Normal', kcalLabel: '~250' },
];

const EVIDENCE_BARS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((label, i) => ({ label, kcal: [140, 200, 140, 200, 140, 700, 650][i] ?? 0 }));

// ---------------------------------------------------------------------------
// Gallery scaffolding (layout only; colours come from tokens)
// ---------------------------------------------------------------------------

const css = {
  section: { padding: '8px 0 24px' } satisfies CSSProperties,
  sectionTitle: { margin: 0, padding: '24px 20px 4px', fontSize: 20, fontWeight: 700 } satisfies CSSProperties,
  groupTitle: { margin: 0, padding: '18px 20px 6px', fontSize: 15, fontWeight: 700 } satisfies CSSProperties,
  state: { padding: '6px 16px 10px' } satisfies CSSProperties,
  caption: { display: 'block', padding: '0 4px 6px', fontSize: 11, fontWeight: 600, color: 'var(--muted)' } satisfies CSSProperties,
  stack: { display: 'flex', flexDirection: 'column', gap: 10 } satisfies CSSProperties,
  sheet: { background: 'var(--bg)', borderRadius: 'var(--r-sheet) var(--r-sheet) 0 0', padding: '10px 16px 24px', boxShadow: 'inset 0 0 0 1px var(--line)' } satisfies CSSProperties,
};

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 style={css.groupTitle}>{title}</h3>
      {children}
    </div>
  );
}

function State({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={css.state}>
      <span style={css.caption}>{label}</span>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function SuggestionStates() {
  const [logged, setLogged] = useState(false);
  return (
    <Group title="C40 SuggestionCard">
      <State label="C40 SuggestionCard / Your usual · fits (tap Log this for the logged state)">
        <SuggestionCard
          role="usual"
          name="Ayam bakar, half rice, ulam"
          reason="You had this 6 times this month"
          kcalLabel="~540 kcal"
          proteinLabel="38g protein"
          placeName="Medan selera nearby"
          fit="fits"
          logged={logged}
          onLog={() => setLogged(true)}
        />
      </State>
      <State label="C40 SuggestionCard / Lighter swap · tight fit">
        <SuggestionCard
          role="lighterSwap"
          name="Mee sup ayam instead of mee goreng"
          reason="Your Friday favourite, about 400 kcal lighter"
          kcalLabel="~430 kcal"
          proteinLabel="26g protein"
          placeName="Nasi kandar near home"
          fit="tightFit"
          onLog={noop}
        />
      </State>
      <State label="C40 SuggestionCard / Something different + Surprise me">
        <div style={css.stack}>
          <SuggestionCard
            role="different"
            name="3-egg omelette, sayur, small rice"
            reason="Not had in 12 days. Easy to make at home"
            kcalLabel="~510 kcal"
            proteinLabel="27g protein"
            placeName="Home"
            fit="fits"
            onLog={noop}
          />
          <SurpriseCard onPress={noop} />
        </div>
      </State>
    </Group>
  );
}

const SALMON: CompareCardProps = {
  name: 'Grilled salmon',
  detail: 'Salmon, small rice',
  numbers: {
    kcalLabel: '~430 kcal',
    rangeLabel: 'likely 340–520',
    macrosLabel: '38g protein · 30g carbs · 16g fat',
    afterLabel: 'After this: 140 kcal left today',
    fit: 'fits',
  },
  onLog: noop,
};

function CompareStates() {
  return (
    <Group title="C62 CompareCard">
      <State label="C62 CompareCard / Fits">
        <CompareCard {...SALMON} />
      </State>
      <State label="C62 CompareCard / Tight fit">
        <CompareCard
          name="Beef burger"
          numbers={{ kcalLabel: '~900 kcal', rangeLabel: 'likely 720–1,080', afterLabel: 'After this: 330 over today', fit: 'tightFit' }}
          onLog={noop}
        />
      </State>
      <State label="C62 CompareCard / Estimating">
        <CompareCard name="Beef burger" />
      </State>
      <State label="C62 CompareCard / Not estimated">
        <CompareCard name="Beef burger" note="Not in your library. It can be estimated when you're back online." />
      </State>
      <State label="C63 GoalDateCard / Range">
        <GoalDateCard
          title="Towards 75.0 kg"
          lines={['3.0 kg to go', 'At your pace now: roughly mid-Dec 2026 to late Feb 2027', "At your plan's pace: around late Nov 2026"]}
          note="An estimate from your last 4 weeks of weigh-ins. It moves as you weigh in."
          actionLabel="Change goal weight"
          onAction={noop}
        />
      </State>
      <State label="C63 GoalDateCard / No goal weight">
        <GoalDateCard title="When could you get there?" lines={["Add a goal weight to see roughly when you'd reach it."]} actionLabel="Add a goal weight" onAction={noop} />
      </State>
      <State label="C64 MenuDishRow / Fits, tight fit, no budget">
        <ul style={{ margin: 0, padding: 0 }}>
          <MenuDishRow name="Grilled chicken salad" kcalLabel="~380 kcal" rangeLabel="likely 270–490" detail="RM 18.00 · 34g protein" fit="fits" onLog={noop} />
          <MenuDishRow name="Sweet and sour pork" kcalLabel="~620 kcal" rangeLabel="likely 430–810" detail="RM 28.00 to share · 22g protein · for one person's share, without rice" fit="tightFit" onLog={noop} />
          <MenuDishRow name="Chicken burger" kcalLabel="~540 kcal" detail="RM 14.90 · 28g protein · calories from the menu" onLog={noop} />
        </ul>
      </State>
    </Group>
  );
}

function InsightStates() {
  const [useful, setUseful] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  return (
    <Group title="C41 InsightCard">
      <State label="C41 InsightCard / New (Useful toggles, Not for me collapses)">
        <InsightCard
          {...DRINKS}
          onLink={noop}
          useful={useful}
          onUseful={() => setUseful((u) => !u)}
          dismissed={dismissed}
          onNotForMe={() => setDismissed(true)}
          onUndo={() => setDismissed(false)}
        />
      </State>
      <State label="C41 InsightCard / Marked useful">
        <InsightCard {...NASI_KANDAR} onLink={noop} useful onUseful={noop} onNotForMe={noop} />
      </State>
      <State label="C41 InsightCard / Early read">
        <InsightCard {...LONG_DAYS} onLink={noop} onUseful={noop} onNotForMe={noop} />
      </State>
      <State label="C41 InsightCard / Dismissed">
        <InsightCard {...LONG_DAYS} dismissed onUndo={noop} />
      </State>
      <State label="C41 InsightCard / Weekly review (no footer)">
        <InsightCard {...DRINKS} footer={false} meta={undefined} />
      </State>
    </Group>
  );
}

function TargetStates() {
  return (
    <Group title="C45 TargetSuggestionCard">
      <State label="C45 TargetSuggestionCard / Compact · waiting (Insights)">
        <TargetSuggestionCard {...TARGET} onKeep={noop} onDetails={noop} />
      </State>
      <State label="C45 TargetSuggestionCard / Full · change pace instead">
        <TargetSuggestionCard {...TARGET} {...TARGET_FULL} onKeep={noop} slowerPace={{ detail: '0.25 kg a week → 1,825 a day', onChoose: noop }} />
      </State>
      <State label="C45 TargetSuggestionCard / Full · held at your minimum">
        <TargetSuggestionCard
          {...TARGET}
          {...TARGET_FULL}
          suggestedKcal="1,600"
          targetNote="At your 0.5 kg a week pace it would be 1,550, so it stays at your 1,600 minimum."
          weekLine="This week: 5 days at 1,800 + 2 days at 1,600 = 12,200 kcal"
          onKeep={noop}
          slowerPace={{ detail: '0.25 kg a week → 1,825 a day', onChoose: noop }}
        />
      </State>
      <State label="C45 TargetSuggestionCard / Full · kept">
        <TargetSuggestionCard
          {...TARGET}
          {...TARGET_FULL}
          keptNote="You kept 1,800 on Fri 30 Oct. The suggestion comes back on Fri 27 Nov, or sooner if your maintenance moves by more than 100 kcal."
          slowerPace={{ detail: '0.25 kg a week → 1,825 a day', onChoose: noop }}
        />
      </State>
    </Group>
  );
}

function EvidenceStates() {
  return (
    <Group title="C42 EvidenceList">
      <State label="C42 EvidenceList / Drinks this week, in a sheet">
        <div style={css.sheet}>
          <EvidenceList summary="11 drinks last week · ~2,170 kcal" bars={EVIDENCE_BARS} barsLabel="Drinks by day, most on Saturday" items={EVIDENCE_ITEMS} onOpen={noop} />
        </div>
      </State>
      <State label="C42 EvidenceList / Empty">
        <EvidenceList summary="Nothing logged behind this yet" items={[]} />
      </State>
    </Group>
  );
}

function RecurringStates() {
  return (
    <Group title="C43 RecurringRow">
      <State label="C43 RecurringRow / Recurring calories">
        <RecurringList
          label="Recurring calories"
          items={[
            { name: 'Teh tarik', frequencyLabel: '~8 a week', kcalLabel: '≈ 1,450' },
            { name: 'Roti canai', frequencyLabel: '~3 a week', kcalLabel: '≈ 900' },
            { name: 'Evening biscuits', frequencyLabel: '~5 a week', kcalLabel: '≈ 750' },
          ]}
        />
      </State>
    </Group>
  );
}

function DishCheckStates() {
  const [answer, setAnswer] = useState<'right' | 'more' | 'less' | undefined>(undefined);
  return (
    <Group title="S34 DishCheckRow">
      <State label="S34 DishCheckRow / Unanswered (tap an answer)">
        <ul style={{ ...css.stack, listStyle: 'none', margin: 0, padding: 0 }}>
          <DishCheckRow
            name="Rice (economy rice)"
            kcalLabel="~200"
            source="catalogue"
            detail="1 scoop · 25 times"
            answer={answer}
            resultLine={answer === 'more' ? 'Usually more. Now ~300 kcal (was ~200).' : answer === 'less' ? 'Usually less. Now ~100 kcal (was ~200).' : answer === 'right' ? 'Looks right. No change.' : undefined}
            onAnswer={setAnswer}
            onUndo={() => setAnswer(undefined)}
          />
        </ul>
      </State>
      <State label="S34 DishCheckRow / Place default · answered Usually less">
        <ul style={{ ...css.stack, listStyle: 'none', margin: 0, padding: 0 }}>
          <DishCheckRow
            name="Rice (nasi kandar)"
            kcalLabel="~330"
            source="placeDefault"
            placeName="Nasi kandar near home"
            detail="Normal · Nasi kandar near home · 8 times"
            answer="less"
            resultLine="Usually less. Now ~330 kcal (was ~430)."
            onAnswer={noop}
            onUndo={noop}
          />
        </ul>
      </State>
      <State label="S34 DishCheckRow / AI guess · Looks right saved as yours">
        <ul style={{ ...css.stack, listStyle: 'none', margin: 0, padding: 0 }}>
          <DishCheckRow
            name="Sup sayur"
            kcalLabel="~90"
            source="aiGuess"
            detail="1 portion · 5 times"
            answer="right"
            resultLine="Looks right. Saved as yours at ~90 kcal."
            onAnswer={noop}
          />
        </ul>
      </State>
    </Group>
  );
}

/** /dev section: suggestions and insights (C40–C43, C45) in every state. */
export function InsightsGallery() {
  return (
    <section style={css.section} aria-labelledby="insights-gallery-title">
      <h2 id="insights-gallery-title" style={css.sectionTitle}>
        Suggestions and insights
      </h2>
      <SuggestionStates />
      <CompareStates />
      <InsightStates />
      <TargetStates />
      <DishCheckStates />
      <EvidenceStates />
      <RecurringStates />
    </section>
  );
}
