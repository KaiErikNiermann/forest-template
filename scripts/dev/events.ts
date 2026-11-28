/*
 * Window events shared by separately bundled dev modules (each is its own
 * bundle, so a constant they share lives in a module with nothing else in it).
 */

/**
 * Sent on window after a rebuild's page replaced the content in place
 * (live-update.ts) instead of reloading: every cache of the old page's spans,
 * trees and elements is stale, as it would be after a reload.
 */
export const CONTENT_SWAPPED = "forester:content-swapped";
