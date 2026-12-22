import type { AiSkipReason } from '@/estimate/types';

/** Shown when a meal needed the AI but nobody is signed in. */
export const SIGN_IN_HINT = 'Sign in under Settings to use AI estimates.';

/** Why an AI call failed, in a few words, so "Try again" isn't a mystery. */
export const FAIL_NOTE: Partial<Record<AiSkipReason, string>> = {
  timeout: 'The estimate took too long to come back.',
  network: "Couldn't reach the estimator.",
  http: 'The estimator had a problem.',
  badResponse: "The estimator's answer couldn't be read.",
  rateLimited: "You've reached the hourly limit for AI estimates. It works again a little later.",
  outdatedServer: 'The estimator needs updating before it can read this.',
};
