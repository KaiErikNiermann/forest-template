export interface PerfHudOptions {
    /** Element to append the overlay to; default document.body. */
    readonly parent?: HTMLElement;
    /** localStorage key remembering the shown state; default "perf-hud". */
    readonly storageKey?: string;
    /** Keyboard toggle; default Shift+F12. Pass null to disable. */
    readonly key?: {
        readonly key: string;
        readonly shiftKey?: boolean;
    } | null;
    /** A checkbox kept in sync with the shown state, which also toggles it. */
    readonly checkbox?: HTMLInputElement;
    /** App counters shown as extra rows, read four times a second: [label, value] pairs. */
    readonly stats?: () => readonly (readonly [string, string])[];
}
export interface PerfHud {
    /** Records `ms` of app work done in one frame (shown as the CPU row). */
    record(ms: number): void;
    show(isShown: boolean): void;
    /** Shows the overlay when hidden and hides it when shown. */
    toggle(): void;
    readonly shown: boolean;
    /** Removes the overlay and its listeners. */
    detach(): void;
}
export declare function attachPerfHud(options?: PerfHudOptions): PerfHud;
