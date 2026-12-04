#!/usr/bin/env node
// replay RECORDING.json --url BASE [--browser chromium|firefox] [--speed X] [--headed]
//                       [--anchor-attribute ATTR] [--error-selector CSS] [--screenshot FILE] [--snapshot-at MS,MS,... --snapshots DIR]
//
// Plays a recording (written by the recorder, bare or inside a copied replay ticket) into a fresh
// browser page at BASE, through Playwright's real input path, and prints what was played as JSON.
// With --snapshot-at, a screenshot and the page's HTML are written to DIR at each recording time.
/* eslint-disable security/detect-non-literal-fs-filename -- the recording path is the command-line argument */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chromium, firefox } from "playwright";
import { parseRecording } from "./format.js";
import { openRecording, replay } from "./replay/replayer.js";
import { snapshotsAt } from "./replay/snapshots.js";
const USAGE = "usage: replay RECORDING.json --url BASE [--browser chromium|firefox] [--speed X] [--headed] [--anchor-attribute ATTR] [--error-selector CSS] [--screenshot FILE] [--snapshot-at MS,MS --snapshots DIR]";
/** The recording in a file: a bare one, or the one inside a replay ticket ({ kind: "page-replay", recording }). */
const recordingIn = (json) => typeof json === "object" && json !== null && json.kind === "page-replay"
    ? json.recording
    : json;
async function main() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            url: { type: "string" },
            browser: { type: "string", default: "chromium" },
            speed: { type: "string", default: "1" },
            headed: { type: "boolean", default: false },
            "anchor-attribute": { type: "string" },
            "error-selector": { type: "string" },
            screenshot: { type: "string" },
            "snapshot-at": { type: "string" },
            snapshots: { type: "string" },
            help: { type: "boolean", short: "h", default: false },
        },
    });
    if (values.help) {
        process.stdout.write(`${USAGE}\n`);
        return;
    }
    const [file] = positionals;
    if (file === undefined || values.url === undefined)
        throw new Error(USAGE);
    if (values.browser !== "chromium" && values.browser !== "firefox")
        throw new Error(`--browser must be chromium or firefox, got ${values.browser}`);
    const speed = Number(values.speed);
    const json = JSON.parse(await readFile(file, "utf8"));
    const rec = parseRecording(recordingIn(json));
    const times = values["snapshot-at"]?.split(",").map(Number) ?? [];
    const badTime = times.some((t) => !Number.isFinite(t) || t < 0);
    if (badTime)
        throw new Error(`--snapshot-at takes recording times in ms, got ${values["snapshot-at"] ?? ""}`);
    if (times.length > 0 && values.snapshots === undefined)
        throw new Error("--snapshot-at needs --snapshots DIR");
    const snaps = times.length > 0 && values.snapshots !== undefined ? snapshotsAt(times, values.snapshots) : null;
    const browser = await (values.browser === "chromium" ? chromium : firefox).launch({
        headless: !values.headed,
    });
    try {
        const { page } = await openRecording(browser, rec, { baseUrl: values.url });
        page.on("pageerror", (error) => {
            process.stderr.write(`page error: ${error.message}\n`);
        });
        const result = await replay(page, rec, {
            speed,
            ...(snaps !== null && { sample: snaps.sample }),
            ...(values["anchor-attribute"] !== undefined && { anchorBy: values["anchor-attribute"] }),
            ...(values["error-selector"] !== undefined && { errorSelector: values["error-selector"] }),
        });
        if (values.screenshot !== undefined)
            await page.screenshot({ path: values.screenshot });
        process.stdout.write(`${JSON.stringify(snaps === null ? result : { ...result, snapshots: snaps.taken }, undefined, 2)}\n`);
    }
    finally {
        await browser.close();
    }
}
try {
    await main();
}
catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
}
//# sourceMappingURL=cli.js.map