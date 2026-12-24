/** Page layout shared by every page (MUI spacing units), so they line up when switching. */
const PAD_MOBILE = 1.5;
const PAD_DESKTOP = 3;
export const PAGE_PAD = { xs: PAD_MOBILE, md: PAD_DESKTOP } as const;
export const PAGE_MAX_WIDTH = 1600;
export const SECTION_GAP = 2;
export const MS_PER_SECOND = 1000;
export const MS_PER_MINUTE = 60_000;
