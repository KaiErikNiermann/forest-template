/**
 * The document tree the prose editor edits: nodes with byte ranges in their
 * tree's source, built from the compiler's own parse (`forester query syntax`,
 * see ./from-syntax.ts) and edited by ./editor.ts. Knows nothing of forester
 * markup beyond what ./schema.ts says about each kind.
 */

/** A byte range in the source, `end` exclusive. */
export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface AstNode {
  /** Index path from the root, e.g. "0.2.1": stable within one parse only. */
  readonly id: string;
  /** The node's schema kind: a command name ("p", "li") or a "#"-kind ("#text", "#math"). */
  readonly kind: string;
  /** All of the node's source bytes. */
  readonly range: Range;
  /** Where its children's bytes live (inside its braces); null for a leaf or opaque node. */
  readonly body: Range | null;
  readonly children: readonly AstNode[];
}

export const findNode = (root: AstNode, id: string): AstNode | null => {
  if (root.id === id) return root;
  for (const child of root.children) {
    if (id === child.id || id.startsWith(`${child.id}.`)) return findNode(child, id);
  }
  return null;
};

/** The parent of the node with `id`, or null for the root or an unknown id. */
export const parentOf = (root: AstNode, id: string): AstNode | null => {
  const dot = id.lastIndexOf(".");
  if (dot === -1) return id === root.id ? null : (root.children.some((c) => c.id === id) ? root : null);
  return findNode(root, id.slice(0, dot));
};

export const isWithin = (id: string, ancestor: string): boolean => id === ancestor || id.startsWith(`${ancestor}.`);

export const walk = (root: AstNode, visit: (node: AstNode, parent: AstNode | null) => void): void => {
  const go = (node: AstNode, parent: AstNode | null): void => {
    visit(node, parent);
    for (const child of node.children) go(child, node);
  };
  go(root, null);
};
