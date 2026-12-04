/**
 * ::= as the drawing sets it (\bnfdefeq, trees/erct-latex-preamble.tree):
 * Euler's period four times, each dot centred on a bar of Euler's equals sign
 * (the bars' centres 0.3475em and 0.1516em above the baseline, the period's
 * 0.0424em, measured on a 20x render of eulervm), in 0.11em columns, kerned
 * 0.05em apart and 0.04em before the equals. A test compares these with the
 * LaTeX macros.
 */
export const DEFEQ = { top: 0.3051, bottom: 0.1092, dot: 0.11, between: 0.05, before: 0.04 } as const;

/**
 * The editor draws the dots as circles rather than the web font's period
 * (0.144em wide, against 0.105em for LaTeX's Euler period and about 0.10em
 * for MathLive's colon dots, which the := in cells uses): 0.105em across,
 * centred on the bars of Euler's equals sign (0.3475em and 0.1516em above the
 * baseline), each column 0.06em from the next, the last 0.03em before the
 * equals (its web font's left side bearing adds 0.069em, measured): the
 * drawing's ink gaps, 0.060em and 0.098em.
 */
export const DEFEQ_EDITOR = { dot: 0.105, top: 0.3475, bottom: 0.1516, between: 0.06, before: 0.03 } as const;
