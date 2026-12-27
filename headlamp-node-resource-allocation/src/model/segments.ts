/**
 * Geometry of the segmented allocation bar used on every page. The track is the resource's
 * allocatable (or, for a workload, its own request), split into:
 *
 *   used      actual consumption that is within the request         (blue)
 *   idle      requested but not used right now: still RESERVED       (purple)
 *   free      allocatable nobody has requested: schedulable headroom (grey)
 *   excess    usage above the request: not reserved, can be evicted  (orange, past the request)
 *
 * Unused requests are never drawn as free: the scheduler cannot hand them to another Pod.
 * When requests or usage exceed the track, the scale grows so nothing is clipped, and `scale`
 * reports where 100% of the track sits.
 */

export interface Segments {
  /** Widths in percent of the drawn bar (sum <= 100). */
  used: number;
  idle: number;
  excess: number;
  free: number;
  /** Position of 100% of the track, in percent of the drawn bar (100 unless overcommitted). */
  trackEnd: number;
  /** Shares of the TRACK (not the drawn bar), for labels. null = unknown. */
  usedPct: number | null;
  requestPct: number | null;
  freePct: number | null;
  /** True when usage is known. Without it the requested part is drawn as one block. */
  usageKnown: boolean;
}

const FULL = 100;

const share = (part: number, whole: number): number => (whole > 0 ? (part / whole) * FULL : 0);

/**
 * @param track    allocatable of the node or cluster (null = unknown)
 * @param request  sum of requests
 * @param usage    actual usage, or null when metrics are unavailable (never treated as 0)
 */
export function allocationSegments(
  track: number | null,
  request: number,
  usage: number | null
): Segments {
  if (track === null || track <= 0) {
    return {
      used: 0,
      idle: 0,
      excess: 0,
      free: 0,
      trackEnd: FULL,
      usedPct: null,
      requestPct: null,
      freePct: null,
      usageKnown: usage !== null,
    };
  }
  const req = Math.max(0, request);
  const use = usage === null ? null : Math.max(0, usage);
  const scaleMax = Math.max(track, req, use ?? 0);
  const usedWithin = use === null ? 0 : Math.min(use, req);
  const excess = use === null ? 0 : Math.max(0, use - req);
  const idle = use === null ? req : req - usedWithin;
  // Free is what is left of the TRACK after requests and any unreserved excess usage.
  const free = Math.max(0, track - req - excess);
  return {
    used: share(usedWithin, scaleMax),
    idle: share(idle, scaleMax),
    excess: share(excess, scaleMax),
    free: share(free, scaleMax),
    trackEnd: share(track, scaleMax),
    usedPct: use === null ? null : share(use, track),
    requestPct: share(req, track),
    freePct: share(Math.max(0, track - req), track),
    usageKnown: use !== null,
  };
}

/**
 * Where the summed limits sit on the drawn bar (percent of the bar), 'beyond' when they are past
 * its end (overcommitted limits are common), or null when there are no limits or no track.
 */
export function limitPosition(
  limit: number | null | undefined,
  track: number | null,
  trackEnd: number
): number | 'beyond' | null {
  if (limit === null || limit === undefined || track === null || track <= 0 || limit <= 0) {
    return null;
  }
  const pos = (limit / track) * trackEnd;
  return pos > FULL ? 'beyond' : pos;
}
