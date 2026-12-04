/**
 * A canonical spelling of a TeX token stream, for deciding whether two
 * formulas say the same thing token by token. MathLive respells what it reads
 * (src/probe-mathlive-respell.ts lists how), so a diff on the raw tokens
 * counts a respelled token as an edit.
 *
 * The canonical form always writes the braces MathLive writes. A brace the
 * author left out becomes a virtual token: it takes part in the comparison
 * (`key`) and writes nothing (`raw` is empty), so keeping the author's text
 * keeps the author's spelling. Every other token has the key and the raw text
 * the source had.
 */

export type CanonicalRule = "script-brace" | "prime" | "argument-brace" | "row-separator";

export const ALL_RULES: ReadonlySet<CanonicalRule> = new Set<CanonicalRule>(["script-brace", "prime", "argument-brace", "row-separator"]);

/** A token as written: the whitespace before it and its text. */
export interface SourceToken {
  readonly lead: string;
  readonly text: string;
}

export interface CanonicalToken {
  /** What is compared. */
  readonly key: string;
  /** Whitespace written before it (empty for a virtual token). */
  readonly lead: string;
  /** What is written back; empty for a virtual token. */
  readonly raw: string;
}

/** Control words that take one argument; MathLive writes the argument in braces. */
const ONE_ARG: ReadonlySet<string> = new Set(String.raw`
  \mathcal \mathbb \mathrm \mathbf \mathit \mathsf \mathtt \mathfrak \mathscr \mathnormal
  \text \textrm \textbf \textit \textsf \texttt \operatorname \boldsymbol \bm
  \vec \hat \bar \tilde \dot \ddot \widehat \widetilde \overline \underline
  \overrightarrow \sqrt \boxed \cancel \mathop \mathbin \mathrel \mathord
`.split(/\s+/).filter((w) => w !== ""));
const TWO_ARGS: ReadonlySet<string> = new Set(String.raw`\frac \dfrac \tfrac \binom \dbinom \tbinom \cfrac`.split(" "));

/** Environments MathLive gives a trailing column to every row of. */
const COLUMNED: ReadonlySet<string> = new Set(["align", "align*"]);

const argCount = (word: string): number => (TWO_ARGS.has(word) ? 2 : (ONE_ARG.has(word) ? 1 : 0));

const real = (t: SourceToken): CanonicalToken => ({ key: t.text, lead: t.lead, raw: t.text });
const virtual = (key: string): CanonicalToken => ({ key, lead: "", raw: "" });

class Canonicalizer {
  readonly out: CanonicalToken[] = [];
  private i = 0;

  constructor(private readonly src: readonly SourceToken[], private readonly rules: ReadonlySet<CanonicalRule>) {}

  run(): readonly CanonicalToken[] {
    // A `}` with no group to close is kept as it is: no token is ever dropped.
    while (this.i < this.src.length) {
      this.sequence();
      const stray = this.src[this.i];
      if (stray !== undefined) { this.out.push(real(stray)); this.i += 1; }
    }
    return this.rules.has("row-separator") ? addRowSeparators(this.out) : this.out;
  }

  /** Tokens up to the `}` that closes the enclosing group (left unread), or the end. */
  private sequence(): void {
    while (this.i < this.src.length) {
      const t = this.src[this.i]!;
      if (t.text === "}") return;
      if (t.text === "{") this.group(t);
      else {
        this.i += 1;
        this.token(t);
      }
    }
  }

  private token(t: SourceToken): void {
    if (t.text === "'" && this.rules.has("prime")) {
      // `'` is `^{\prime}` and `''` is `^{\doubleprime}`, and nothing else is.
      const double = this.src[this.i]?.text === "'" && this.src[this.i]?.lead === "";
      if (double) this.i += 1;
      this.out.push({ key: "^", lead: t.lead, raw: double ? "''" : "'" }, virtual("{"), virtual(double ? String.raw`\doubleprime` : String.raw`\prime`), virtual("}"));
      return;
    }
    this.out.push(real(t));
    const script = t.text === "^" || t.text === "_";
    const count = script ? (this.rules.has("script-brace") ? 1 : 0) : (this.rules.has("argument-brace") ? argCount(t.text) : 0);
    for (let k = 0; k < count; k += 1) this.argument();
  }

  /** The group opened by `open` (at the read position), through its closing brace. */
  private group(open: SourceToken): void {
    this.i += 1;
    this.out.push(real(open));
    this.sequence();
    const close = this.src[this.i];
    if (close !== undefined) { this.out.push(real(close)); this.i += 1; }
  }

  /** One argument: a group as written, or a single token that MathLive would put in braces. */
  private argument(): void {
    const next = this.src[this.i];
    if (next === undefined || next.text === "}" || next.text === "[") return;
    if (next.text === "{") {
      this.group(next);
      return;
    }
    this.i += 1;
    this.out.push(virtual("{"));
    this.token(next);
    this.out.push(virtual("}"));
  }
}

/** The name of the environment a `\begin` or `\end` at `at` opens, and the index past its `}`. */
const envName = (tokens: readonly CanonicalToken[], at: number): { readonly name: string; readonly end: number } | null => {
  if (tokens[at + 1]?.key !== "{") return null;
  let name = "";
  for (let k = at + 2; k < tokens.length; k += 1) {
    const key = tokens[k]!.key;
    if (key === "}") return { name, end: k + 1 };
    name += key;
  }
  return null;
};

interface Frame {
  readonly columned: boolean;
  amp: boolean;
}

const ROW_END = String.raw`\\`;
const BEGIN = String.raw`\begin`;
const END = String.raw`\end`;

/** A virtual `&` ends every row of an `align` that has no `&`, including a last empty one. */
const addRowSeparators = (tokens: readonly CanonicalToken[]): readonly CanonicalToken[] => {
  const out: CanonicalToken[] = [];
  const frames: Frame[] = [];
  const endRow = (frame: Frame | undefined): void => {
    if (frame?.columned === true && !frame.amp) out.push(virtual("&"));
    if (frame !== undefined) frame.amp = false;
  };
  let i = 0;
  while (i < tokens.length) {
    const key = tokens[i]!.key;
    const env = key === BEGIN || key === END ? envName(tokens, i) : null;
    if (env === null) {
      const top = frames.at(-1);
      if (key === "&" && top !== undefined) top.amp = true;
      if (key === ROW_END) endRow(top);
      out.push(tokens[i]!);
      i += 1;
      continue;
    }
    if (key === BEGIN) frames.push({ columned: COLUMNED.has(env.name), amp: false });
    else endRow(frames.pop());
    out.push(...tokens.slice(i, env.end));
    i = env.end;
  }
  return out;
};

export const canonicalTokens = (tokens: readonly SourceToken[], rules: ReadonlySet<CanonicalRule> = ALL_RULES): readonly CanonicalToken[] =>
  new Canonicalizer(tokens, rules).run();
