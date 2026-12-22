import { useEffect, useState } from 'react';
import { db } from '@/db/db';
import { loadEstimateContext } from '@/db/logging';
import { getProfile } from '@/db/repo';
import { MAX_COMPARED, splitMeals } from '@/domain/compare';
import { estimateMeal, needsAi } from '@/estimate/service';
import type { EstimateRequest, EstimateResult } from '@/estimate/types';
import { FAIL_NOTE, SIGN_IN_HINT } from '@/screens/Log/estimateNotes';
import type { ComparedMeal, Comparison } from '@/state/ui';

/** Said under a meal the AI had to read and couldn't. */
function noteFor(result: EstimateResult): string {
  switch (result.aiSkipped) {
    case 'offline':
      return "Not in your library. It can be estimated when you're back online.";
    case 'notSignedIn':
      return `Not in your library. ${SIGN_IN_HINT}`;
    case 'off':
      return 'Not in your library, and AI estimates are off in Settings.';
    default:
      return (result.aiSkipped && FAIL_NOTE[result.aiSkipped]) ?? "Couldn't estimate this one.";
  }
}

/**
 * Without the AI, a food nobody recognised comes back as a standard guess. That is fine to log and
 * correct, but comparing with it would say nothing, so the meal goes without numbers.
 */
function settle(meal: ComparedMeal, req: EstimateRequest, result: EstimateResult): ComparedMeal {
  const guessed = result.method === 'local' && needsAi(req, result);
  if (guessed || result.items.length === 0 || result.items.some((item) => item.pendingEstimate)) {
    return { ...meal, status: 'unknown', items: [], note: noteFor(result), ...(result.aiSkipped === 'off' ? { final: true } : {}) };
  }
  return { ...meal, status: 'ready', items: result.items };
}

/**
 * Estimates each typed meal, all at once and each on its own card. No Place goes along: the
 * options are often from different ones, and the oil or portions of where you are now would skew
 * them all. `initial` is a comparison Review gave back; only what hadn't finished runs again.
 */
export function useComparison(initial: Comparison | null) {
  const [comparison, setComparison] = useState<Comparison | null>(initial);
  // Bumped by Compare and Try again; what is 'estimating' then is what runs.
  const [run, setRun] = useState(0);

  useEffect(() => {
    const waiting = comparison?.meals.filter((m) => m.status === 'estimating') ?? [];
    if (waiting.length === 0) return;
    const controller = new AbortController();
    const finish = (done: ComparedMeal) => {
      if (controller.signal.aborted) return;
      setComparison((c) => c && { ...c, meals: c.meals.map((m) => (m.id === done.id ? done : m)) });
    };
    const context = Promise.all([loadEstimateContext(db), getProfile(db)]);
    for (const meal of waiting) {
      const req: EstimateRequest = { text: meal.text };
      void context
        .then(([ctx, profile]) => estimateMeal(req, ctx, { signal: controller.signal, mode: profile?.aiEstimates }))
        .then((result) => finish(settle(meal, req, result)))
        .catch(() => finish({ ...meal, status: 'unknown', items: [], note: "Couldn't estimate this one." }));
    }
    return () => controller.abort();
    // Results change `comparison` too, and must not start the run again.
  }, [run]);

  /** Starts a comparison; false when the text names fewer than two meals. */
  const compare = (text: string): boolean => {
    const names = splitMeals(text);
    if (names.length < 2) return false;
    setComparison({
      meals: names.slice(0, MAX_COMPARED).map((name) => ({ id: globalThis.crypto.randomUUID(), text: name, status: 'estimating', items: [] })),
      cut: names.length > MAX_COMPARED,
    });
    setRun((n) => n + 1);
    return true;
  };
  const retry = () => {
    setComparison((c) => c && { ...c, meals: c.meals.map((m) => (m.status === 'unknown' && !m.final ? { id: m.id, text: m.text, status: 'estimating', items: [] } : m)) });
    setRun((n) => n + 1);
  };
  const clear = () => {
    setComparison(null);
    setRun((n) => n + 1);
  };
  return { comparison, compare, retry, clear };
}
