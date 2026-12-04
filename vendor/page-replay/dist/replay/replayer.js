// Plays a recording back into a page through Playwright's real input path: `page.mouse`,
// `page.keyboard` and `page.touchscreen` go through the Chrome DevTools Protocol's Input domain
// in Chromium and through Juggler in Firefox, so the page sees trusted events. Nothing here
// dispatches a synthetic event (`dispatchEvent`): those are `isTrusted: false` and behave
// differently (default actions, focus, text input, hit testing).
import { isErrorEvent, } from "../format.js";
import { watchPageErrors } from "../page-errors.js";
import { createPlanner, inputAction } from "./plan.js";
import { createClickCounter } from "./clicks.js";
import { playSchedule, systemClock } from "./schedule.js";
import { aimPoint, anchorSelector, createShifts, } from "./targets.js";
/** A touch must stay within this many px of where it began to count as a tap in Firefox. */
const TAP_SLOP_PX = 12;
const SCROLL_AFTER_INPUT_MS = 600;
const DEFAULT_SETTLE_MS = 300;
const RESTORED_FLAG = "__page_replay_restored__";
const TOUCH_TYPE = {
    down: "touchStart",
    move: "touchMove",
    up: "touchEnd",
    cancel: "touchCancel",
};
const buttonOf = (b) => {
    if (b === 2)
        return "right";
    if (b === 1)
        return "middle";
    return "left";
};
/**
 * A page in the recording's starting state: its viewport, device pixel ratio and touch support,
 * its storage entries (written before any page script runs, once per session), loaded at its
 * URL under `baseUrl`, scrolled to its starting scroll.
 */
export async function openRecording(browser, rec, options) {
    const context = await browser.newContext({
        viewport: { width: rec.viewport.w, height: rec.viewport.h },
        deviceScaleFactor: rec.viewport.dpr,
        hasTouch: rec.hasTouch,
    });
    const url = new URL(rec.url, options.baseUrl);
    await context.addInitScript((init) => {
        if (location.origin !== init.origin)
            return;
        try {
            if (sessionStorage.getItem(init.flag) !== null)
                return;
            sessionStorage.setItem(init.flag, "1");
            for (const [k, v] of Object.entries(init.storage.local))
                localStorage.setItem(k, v);
            for (const [k, v] of Object.entries(init.storage.session))
                sessionStorage.setItem(k, v);
        }
        catch {
            // Storage blocked: the page starts without it.
        }
    }, { origin: url.origin, flag: RESTORED_FLAG, storage: rec.storage });
    const page = await context.newPage();
    await page.goto(url.href);
    await setScroll(page, "window", rec.scroll.x, rec.scroll.y);
    // A deliberate, caller-set pause for the page's own load-time work to settle.
    // eslint-disable-next-line sonarjs/no-fixed-wait-in-tests
    await page.waitForTimeout(options.settleMs ?? DEFAULT_SETTLE_MS);
    return { context, page };
}
/** Sets a scroll position: the window's, or the element a selector path names. */
async function setScroll(page, target, x, y) {
    await page.evaluate((to) => {
        const el = to.target === "window" ? undefined : document.querySelector(to.target);
        if (el)
            el.scrollTo({ left: to.x, top: to.y, behavior: "instant" });
        else
            window.scrollTo({ left: to.x, top: to.y, behavior: "instant" });
    }, { target, x, y });
}
const touchPointOf = (e) => ({
    x: e.x,
    y: e.y,
    id: e.pointerId,
    radiusX: Math.max(e.width / 2, 1),
    radiusY: Math.max(e.height / 2, 1),
    force: e.pressure > 0 ? e.pressure : 0.5,
});
/**
 * Touch through the real input path. Chromium takes whole gestures through the DevTools
 * Protocol (`Input.dispatchTouchEvent`); Playwright's own `touchscreen` can only tap, which is
 * all Firefox gets: a touch that stays within a few px is a tap, a drag is not replayed.
 */
class TouchPlayer {
    page;
    cdp;
    active = new Map();
    begin = new Map();
    constructor(page, cdp) {
        this.page = page;
        this.cdp = cdp;
    }
    async playCdp(cdp, e) {
        const isDown = e.type === "down";
        // A move of a touch we never saw start has nothing to move.
        if (!isDown && e.type === "move" && !this.active.has(e.pointerId))
            return;
        if (isDown || e.type === "move")
            this.active.set(e.pointerId, touchPointOf(e));
        const touchPoints = [...this.active.values()].filter((p) => e.type !== "up" || p.id !== e.pointerId);
        await cdp.send("Input.dispatchTouchEvent", { type: TOUCH_TYPE[e.type], touchPoints });
        if (e.type === "up" || e.type === "cancel")
            this.active.delete(e.pointerId);
    }
    async playTap(e) {
        if (e.type === "down") {
            this.begin.set(e.pointerId, { x: e.x, y: e.y });
            return true;
        }
        if (e.type !== "up")
            return true;
        const from = this.begin.get(e.pointerId);
        this.begin.delete(e.pointerId);
        if (!from || Math.hypot(e.x - from.x, e.y - from.y) > TAP_SLOP_PX)
            return false;
        await this.page.touchscreen.tap(from.x, from.y);
        return true;
    }
    /** Returns false when the replayer cannot play it. */
    async play(e) {
        if (!this.cdp)
            return await this.playTap(e);
        await this.playCdp(this.cdp, e);
        return true;
    }
}
/** The anchored element's box, or why there is none: no match, or several. */
async function anchorBox(page, selector) {
    const { count, box } = await page.evaluate((sel) => {
        const found = document.querySelectorAll(sel);
        const rect = found.length === 1 ? found[0]?.getBoundingClientRect() : undefined;
        return {
            count: found.length,
            box: rect && { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        };
    }, selector);
    if (box !== undefined)
        return box;
    return count === 0 ? "target-missing" : "target-ambiguous";
}
class Replayer {
    page;
    touch;
    wheelScale;
    anchorBy;
    planner;
    at = { x: NaN, y: NaN };
    /** Each press's place in its click series, which a release repeats (a double click needs it: clicks.ts). */
    clicks = createClickCounter();
    shifts = createShifts();
    clickCount = 1;
    skipped = {};
    fallbacks = {};
    retargeted = 0;
    constructor(page, touch, scrollAfterInputMs, wheelScale, anchorBy) {
        this.page = page;
        this.touch = touch;
        this.wheelScale = wheelScale;
        this.anchorBy = anchorBy;
        this.planner = createPlanner(scrollAfterInputMs);
    }
    count(reason) {
        this.skipped[reason] = (this.skipped[reason] ?? 0) + 1;
    }
    async moveTo(x, y) {
        if (x === this.at.x && y === this.at.y)
            return;
        await this.page.mouse.move(x, y);
        this.at.x = x;
        this.at.y = y;
    }
    /** How far the press `e` is aimed from where it was recorded: zero without a usable target. */
    async aim(e, target) {
        if (target === undefined || this.anchorBy === undefined)
            return { dx: 0, dy: 0 };
        const box = await anchorBox(this.page, anchorSelector(this.anchorBy, target.anchor));
        if (typeof box === "string") {
            this.fallbacks[box] = (this.fallbacks[box] ?? 0) + 1;
            return { dx: 0, dy: 0 };
        }
        this.retargeted += 1;
        const to = aimPoint(target, box);
        return { dx: to.x - e.x, dy: to.y - e.y };
    }
    /**
     * The event as it is played. A press fixes the shift for its pointer, which the moves and the
     * release after it keep; a release with no press before it aims by its own target.
     */
    async shifted(e) {
        if (e.type === "down" || (e.type === "up" && !this.shifts.has(e.pointerId))) {
            const { dx, dy } = await this.aim(e, e.target);
            this.shifts.set(e.pointerId, dx, dy);
        }
        const out = this.shifts.apply(e);
        if (e.type === "up" || e.type === "cancel")
            this.shifts.clear(e.pointerId);
        return out;
    }
    async pointer(recorded) {
        const e = await this.shifted(recorded);
        if (e.pointerType === "touch") {
            if (!(await this.touch.play(e)))
                this.count("touch-gesture-in-firefox");
            return;
        }
        await this.moveTo(e.x, e.y);
        if (e.type === "down") {
            this.clickCount = this.clicks.press(recorded);
            await this.page.mouse.down({ button: buttonOf(e.button), clickCount: this.clickCount });
        }
        else if (e.type === "up")
            await this.page.mouse.up({ button: buttonOf(e.button), clickCount: this.clickCount });
    }
    async input(e) {
        const action = inputAction(e.inputType, e.data);
        if (action.kind === "text")
            await this.page.keyboard.insertText(action.text);
        else if (action.kind === "press")
            await this.page.keyboard.press(action.key);
        else
            this.count(action.reason);
    }
    async play(e) {
        if (e.type === "cancel")
            this.shifts.clear(e.pointerId);
        const decision = this.planner.decide(e);
        if (decision.kind === "skip") {
            this.count(decision.reason);
            return;
        }
        switch (e.type) {
            case "move":
            case "down":
            case "up":
            case "cancel": {
                await this.pointer(e);
                break;
            }
            case "wheel": {
                await this.moveTo(e.x, e.y);
                await this.page.mouse.wheel(e.dx * this.wheelScale, e.dy * this.wheelScale);
                break;
            }
            case "scroll": {
                await setScroll(this.page, e.target, e.x, e.y);
                break;
            }
            case "resize": {
                await this.page.setViewportSize({ width: e.w, height: e.h });
                break;
            }
            case "keydown": {
                await this.page.keyboard.down(e.key);
                break;
            }
            case "keyup": {
                await this.page.keyboard.up(e.key);
                break;
            }
            case "beforeinput": {
                await this.input(e);
                break;
            }
            case "compositionend": {
                // The committed text; the composition's own steps are the IME's, not replayable.
                if (e.data === "")
                    this.count("empty-text");
                else
                    await this.page.keyboard.insertText(e.data);
                break;
            }
            default: {
                break;
            }
        }
    }
}
const errorKey = (e) => `${e.source}\n${e.message}`;
/** Stops the page's error watch and sets what it saw beside what the recording had. */
async function collectErrors(page, rec, watchedElements, watchStart, speed) {
    let kept;
    try {
        kept = await page.evaluate(() => {
            const watch = Reflect.get(globalThis, "__page_replay_watch__");
            watch?.stop();
            return watch?.events;
        });
    }
    catch {
        // The page is gone (closed, crashed): nothing to collect.
    }
    const recorded = rec.events.filter(isErrorEvent);
    const replayed = (kept ?? []).map((e) => ({
        t: Math.round((e.at - watchStart) * speed * 10) / 10,
        type: "error",
        source: e.source,
        message: e.message,
    }));
    const comparable = (e) => watchedElements || e.source !== "element";
    const want = recorded.filter((e) => comparable(e)).map((e) => errorKey(e));
    const got = replayed.filter((e) => comparable(e)).map((e) => errorKey(e));
    return { recorded, replayed, same: want.length === got.length && want.every((k, i) => k === got[i]), lost: kept === undefined };
}
/**
 * Plays `rec` into `page`, which must be in the recording's starting state (`openRecording`).
 * Events keep their recorded timing; moves and scrolls the next one overtook are dropped when
 * the replay runs behind.
 */
export async function replay(page, rec, options = {}) {
    const needsCdp = rec.events.some((e) => "pointerType" in e && e.pointerType === "touch");
    const cdp = needsCdp && page.context().browser()?.browserType().name() === "chromium"
        ? await page.context().newCDPSession(page)
        : undefined;
    // Measured at DPR 2 (test/e2e.test.ts): Chromium reports a wheel the page receives as the
    // delta Playwright sent divided by the device pixel ratio (300 sent, deltaY 150, scrolled
    // 300 px); Firefox reports it unchanged. Sending delta x DPR makes Chromium's page see the
    // recorded delta again.
    const isChromium = page.context().browser()?.browserType().name() === "chromium";
    const player = new Replayer(page, new TouchPlayer(page, cdp), options.scrollAfterInputMs ?? SCROLL_AFTER_INPUT_MS, isChromium ? rec.viewport.dpr : 1, options.anchorBy);
    // The same function the recorder runs, run in the page (Playwright sends its source).
    await page.evaluate(watchPageErrors, {
        ...(options.errorSelector !== undefined && { selector: options.errorSelector }),
    });
    const watchStart = await page.evaluate(() => performance.now());
    const sample = options.sample;
    const sampler = sample && {
        everyMs: sample.everyMs,
        run: (elapsedMs) => sample.run(page, elapsedMs),
    };
    const stats = await playSchedule(rec.events, rec.durationMs, {
        clock: options.clock ?? systemClock,
        speed: options.speed ?? 1,
        apply: (e) => player.play(e),
        ...(sampler && { sampler }),
        ...(options.tailMs !== undefined && { tailMs: options.tailMs }),
    });
    await cdp?.detach();
    const skippedTotal = Object.values(player.skipped).reduce((a, b) => a + b, 0);
    const errors = await collectErrors(page, rec, options.errorSelector !== undefined, watchStart, options.speed ?? 1);
    // The schedule counts an event as applied once the replayer has looked at it.
    return {
        events: rec.events.length,
        ...stats,
        applied: stats.applied - skippedTotal,
        skipped: player.skipped,
        retargeted: player.retargeted,
        fallbacks: player.fallbacks,
        errors,
    };
}
//# sourceMappingURL=replayer.js.map