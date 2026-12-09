// Shared by Convex validators and the UI so the two can never drift.
export const CATEGORIES = [
  "power tools",
  "hand tools",
  "garden",
  "kitchen",
  "camping",
  "cleaning",
  "other",
] as const;

export const CONDITIONS = ["like new", "good", "fair", "worn"] as const;

export type Category = (typeof CATEGORIES)[number];
export type Condition = (typeof CONDITIONS)[number];

export const LIMITS = {
  nameMax: 80,
  descriptionMax: 500,
  maxLoanDays: 30,
} as const;

// How long a signed request stays valid, to stop replays.
export const SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;

export const NOTIFY_MAX_ATTEMPTS = 5;
// Manual retries per notification. A transient failure already got 5 automatic
// attempts each round, so a few more rounds is plenty before someone investigates.
export const NOTIFY_MAX_MANUAL_RETRIES = 3;
