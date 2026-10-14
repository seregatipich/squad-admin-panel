import {
  ALT_DETECTION_DEFAULT_WEIGHT_COPLAY_OVERLAP,
  ALT_DETECTION_DEFAULT_WEIGHT_SHARED_IP,
  ALT_DETECTION_DEFAULT_WEIGHT_SHARED_NAME,
  ALT_DETECTION_DEFAULT_WEIGHT_STEAMID_PROXIMITY,
  ALT_DETECTION_DEFAULT_WEIGHT_YOUNG_ACCOUNT,
} from '@squad/db/schema';

/**
 * Confidence band assigned to a candidate once its score has been computed.
 * `high` sorts most likely to be a genuine alt/twink of the target player.
 */
export type AltConfidence = 'low' | 'medium' | 'high';

/**
 * On/off inputs to {@link computeAltScore}: a count for the two "how many"
 * signals, a boolean for the two "is it true" signals. The formula only cares
 * whether each signal is present, not its magnitude.
 */
export interface AltScoreSignals {
  /** Count of *non-ignored* shared-IP matches (0 if none, or if every match is on the ignore list). */
  sharedIpCount: number;
  /** Count of historical nicknames the target and candidate share. */
  sharedNameCount: number;
  /** Candidate account created after the target's most recent ban. */
  youngAccount: boolean;
  /** Both accounts have a SteamID64 and their delta is below the configured threshold. */
  steamidClose: boolean;
  /**
   * The pair's rolling-window `player_coplay.overlap_seconds` is at or above the
   * configured threshold: they regularly play simultaneously, which looks more
   * like friends than an alt/twink pair.
   */
  coplayOverlap: boolean;
}

export interface AltScoreWeights {
  weightSharedIp: number;
  weightSharedName: number;
  weightYoungAccount: number;
  weightSteamidProximity: number;
  /**
   * Stored and configured as a positive integer; {@link computeAltScore}
   * subtracts it from the score when {@link AltScoreSignals.coplayOverlap} is
   * true. Never negate this value before passing it in.
   */
  weightCoplayOverlap: number;
}

export interface AltConfidenceThresholds {
  mediumThreshold: number;
  highThreshold: number;
}

export const DEFAULT_ALT_SCORE_WEIGHTS: AltScoreWeights = {
  weightSharedIp: ALT_DETECTION_DEFAULT_WEIGHT_SHARED_IP,
  weightSharedName: ALT_DETECTION_DEFAULT_WEIGHT_SHARED_NAME,
  weightYoungAccount: ALT_DETECTION_DEFAULT_WEIGHT_YOUNG_ACCOUNT,
  weightSteamidProximity: ALT_DETECTION_DEFAULT_WEIGHT_STEAMID_PROXIMITY,
  weightCoplayOverlap: ALT_DETECTION_DEFAULT_WEIGHT_COPLAY_OVERLAP,
};

/**
 * Computes a candidate's alt-detection score: the sum of the weights of every
 * triggered signal, minus the co-play anti-signal. Each signal contributes its
 * weight at most once (five shared IPs score the same as one), and a candidate
 * whose shared IPs are all ignored (`sharedIpCount === 0`) gets nothing for it.
 *
 * `coplayOverlap` is *subtracted*, not added. The result is left unclamped and
 * may go negative; {@link confidenceFor} still maps any score below
 * `mediumThreshold` to `'low'`.
 */
export function computeAltScore(signals: AltScoreSignals, weights: AltScoreWeights): number {
  let score = 0;
  if (signals.sharedIpCount > 0) score += weights.weightSharedIp;
  if (signals.sharedNameCount > 0) score += weights.weightSharedName;
  if (signals.youngAccount) score += weights.weightYoungAccount;
  if (signals.steamidClose) score += weights.weightSteamidProximity;
  if (signals.coplayOverlap) score -= weights.weightCoplayOverlap;
  return score;
}

/**
 * Maps a score to a confidence band using the two configured cutoffs.
 * Boundaries are inclusive on the lower end: a score exactly at
 * `mediumThreshold` is `medium`, and one exactly at `highThreshold` is `high`.
 */
export function confidenceFor(score: number, thresholds: AltConfidenceThresholds): AltConfidence {
  if (score >= thresholds.highThreshold) return 'high';
  if (score >= thresholds.mediumThreshold) return 'medium';
  return 'low';
}
