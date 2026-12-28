/** Page layout shared by every page (MUI spacing units), so they line up when switching. */
const PAD_MOBILE = 1.5;
const PAD_DESKTOP = 3;
export const PAGE_PAD = { xs: PAD_MOBILE, md: PAD_DESKTOP } as const;
export const PAGE_MAX_WIDTH = 1600;
export const SECTION_GAP = 2;
export const MS_PER_SECOND = 1000;
export const MS_PER_MINUTE = 60_000;

/**
 * Page sizes for the long lists (nodes, workloads, pods). Headlamp's table starts at the first
 * option, and its own default of 15 hid most rows on large clusters.
 */
const ROWS_DEFAULT = 50;
const ROWS_MORE = 100;
const ROWS_MOST = 250;
export const LONG_LIST_ROWS = [ROWS_DEFAULT, ROWS_MORE, ROWS_MOST];
