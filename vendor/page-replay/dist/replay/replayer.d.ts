import type { Browser, BrowserContext, Page } from "playwright";
import { type ErrorRecEvent, type Recording } from "../format.js";
import { type SkipReason } from "./plan.js";
import { type Clock } from "./schedule.js";
import { type AnchorBy, type FallbackReason } from "./targets.js";
export interface ReplayOptions {
    /** 1 plays at the recorded timing; default 1. */
    readonly speed?: number;
    /** Called about every `everyMs` of recording time while the replay runs. */
    readonly sample?: {
        readonly everyMs: number;
        readonly run: (page: Page, elapsedMs: number) => Promise<void>;
    };
    /** A scroll this soon after a wheel or key event is left to the browser; default 600. */
    readonly scrollAfterInputMs?: number;
    /** Recording time kept after the last event; default 1000. */
    readonly tailMs?: number;
    readonly clock?: Clock;
    /**
     * Aims a press at the element it landed on rather than the recorded coordinates, for events
     * that carry a `target` (the recorder's `anchor` option). A string is the attribute that holds
     * the anchor (`"data-src"` finds `[data-src="<anchor>"]`); a function maps an anchor to a CSS
     * selector. The press goes to the element's box at the recorded offset (scaled when the box
     * has changed size) when exactly one element matches; otherwise it goes to the recorded
     * coordinates and is counted in the result's `fallbacks`. Without it targets are ignored.
     */
    readonly anchorBy?: AnchorBy;
    /**
     * The CSS selector whose added elements' text counts as a page error while replaying, as the
     * recorder's `errorSelector` did; without it recorded `element` errors are not compared.
     */
    readonly errorSelector?: string;
}
/** The errors of a replay next to the recorded ones, so a caller can tell if it ended alike. */
export interface ReplayErrors {
    /** The recording's `error` events. */
    readonly recorded: readonly ErrorRecEvent[];
    /** Errors seen while replaying, `t` in recording ms (scaled by the replay's speed). */
    readonly replayed: readonly ErrorRecEvent[];
    /**
     * Whether the replayed errors are the recorded ones, in order, by source and message. `element`
     * errors count only when the replay was given an `errorSelector`.
     */
    readonly same: boolean;
    /** True when the page was left or reloaded during the replay, so `replayed` is incomplete. */
    readonly lost: boolean;
}
export interface ReplayResult {
    readonly events: number;
    /** Events played into the page. */
    readonly applied: number;
    /** Pointer moves, scrolls and resizes the next one had already overtaken. */
    readonly dropped: number;
    /** Events the replayer cannot or should not play, by reason. */
    readonly skipped: Readonly<Partial<Record<SkipReason | "touch-gesture-in-firefox", number>>>;
    readonly maxLagMs: number;
    readonly elapsedMs: number;
    /** Presses aimed at their anchored element (`anchorBy`), counted once per press (its release follows it). */
    readonly retargeted: number;
    /** Presses with a target that went to their recorded coordinates instead, by reason. */
    readonly fallbacks: Readonly<Partial<Record<FallbackReason, number>>>;
    readonly errors: ReplayErrors;
}
export interface OpenOptions {
    /** Origin and base path the recording's URL is resolved against, e.g. http://127.0.0.1:5173. */
    readonly baseUrl: string;
    /** Wait after load and the scroll restore, ms; default 300. */
    readonly settleMs?: number;
}
export interface ReplayPage {
    readonly context: BrowserContext;
    readonly page: Page;
}
/**
 * A page in the recording's starting state: its viewport, device pixel ratio and touch support,
 * its storage entries (written before any page script runs, once per session), loaded at its
 * URL under `baseUrl`, scrolled to its starting scroll.
 */
export declare function openRecording(browser: Browser, rec: Recording, options: OpenOptions): Promise<ReplayPage>;
/**
 * Plays `rec` into `page`, which must be in the recording's starting state (`openRecording`).
 * Events keep their recorded timing; moves and scrolls the next one overtook are dropped when
 * the replay runs behind.
 */
export declare function replay(page: Page, rec: Recording, options?: ReplayOptions): Promise<ReplayResult>;
