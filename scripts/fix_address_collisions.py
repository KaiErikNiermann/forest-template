"""Reallocate inline \\subtree addresses that collide with a .tree file.

A tree's address comes either from a file named after it or from an inline
``\\subtree[id]{...}``. forester encodes addresses with an uppercase base36
alphabet, the VS Code extension with a lowercase one, and until both sides
learned to fold case each read the other's addresses as free -- so the same
slot got handed out twice, once as a lowercase inline subtree and once as an
uppercase file. Two trees then share one address and any "which file holds
tree X?" lookup can answer with either.

Both allocators fold case now, so no *new* pair can be created; this repairs
the pairs already on disk by moving the inline claimant to a fresh address.
The file keeps its id, so every reference that points at the file keeps
working. References to the inline id are rewritten along with the declaration.

Idempotent: re-running after a successful pass finds no collisions and exits 0.
"""

from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

BASE36_DIGITS: Final = "0123456789abcdefghijklmnopqrstuvwxyz"
STEM_WIDTH: Final = 4
STEM_RE: Final = re.compile(r"^[0-9A-Za-z]{4}$")
SUBTREE_DECL_RE: Final = re.compile(r"\\subtree\[([^\]\n]+)\]")

#: Every way a tree id can be referenced. Each pattern takes the id verbatim.
REFERENCE_TEMPLATES: Final = (
    r"\\(?:transclude|import|export|ref|link)\{{{id}\}}",
    r"\]\({id}\)",
    r"\[\[{id}\]\]",
)


def to_stem(value: int) -> str:
    """Render ``value`` as a fixed-width lowercase base36 stem."""
    digits = []
    for _ in range(STEM_WIDTH):
        value, remainder = divmod(value, 36)
        digits.append(BASE36_DIGITS[remainder])
    return "".join(reversed(digits))


def from_stem(stem: str) -> int | None:
    """Decode a generated-shaped stem, case-insensitively; ``None`` otherwise."""
    if not STEM_RE.match(stem):
        return None
    total = 0
    for character in stem.lower():
        index = BASE36_DIGITS.find(character)
        if index < 0:
            return None
        total = total * 36 + index
    return total


@dataclass(frozen=True)
class Collision:
    """One address claimed by both a file and an inline subtree."""

    inline_id: str
    declared_in: Path
    file_path: Path
    new_id: str = ""


@dataclass
class Scan:
    """Everything claimed in the forest, folded to one key per address."""

    claimed_keys: set[int] = field(default_factory=set)
    collisions: list[Collision] = field(default_factory=list)


def scan(trees_dir: Path) -> Scan:
    files_by_key: dict[int, Path] = {}
    for path in sorted(trees_dir.glob("*.tree")):
        if (key := from_stem(path.stem)) is not None:
            files_by_key[key] = path

    result = Scan(claimed_keys=set(files_by_key))
    for path in sorted(trees_dir.glob("*.tree")):
        source = path.read_text(encoding="utf-8", errors="replace")
        for match in SUBTREE_DECL_RE.finditer(source):
            inline_id = match.group(1).strip()
            if (key := from_stem(inline_id)) is None:
                continue
            result.claimed_keys.add(key)
            # A file whose *name* differs from the inline id but folds to the
            # same address is the collision. Same spelling would mean the
            # inline subtree simply lives in its own file, which is fine.
            owner = files_by_key.get(key)
            if owner is not None and owner.stem != inline_id:
                result.collisions.append(
                    Collision(inline_id=inline_id, declared_in=path, file_path=owner)
                )
    return result


def allocate(result: Scan) -> list[Collision]:
    """Assign each collision the next free address above everything claimed."""
    claimed = set(result.claimed_keys)
    candidate = max(claimed, default=0) + 1
    allocated: list[Collision] = []
    for collision in result.collisions:
        while candidate in claimed:
            candidate += 1
        claimed.add(candidate)
        allocated.append(
            Collision(
                inline_id=collision.inline_id,
                declared_in=collision.declared_in,
                file_path=collision.file_path,
                new_id=to_stem(candidate),
            )
        )
    return allocated


def rewrite(source: str, old_id: str, new_id: str) -> tuple[str, int]:
    """Retarget the declaration and every reference to ``old_id`` (exact case)."""
    escaped = re.escape(old_id)
    patterns = (rf"\\subtree\[{escaped}\]", *(t.format(id=escaped) for t in REFERENCE_TEMPLATES))
    count = 0
    for pattern in patterns:
        source, replaced = re.subn(
            pattern,
            lambda match: match.group(0).replace(old_id, new_id),
            source,
        )
        count += replaced
    return source, count


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trees", type=Path, default=Path("trees"))
    parser.add_argument("--apply", action="store_true", help="write changes (default: dry run)")
    args = parser.parse_args()

    result = scan(args.trees)
    if not result.collisions:
        print("No address collisions found.")
        return 0

    allocated = allocate(result)
    print(f"{len(allocated)} address(es) claimed by both a file and an inline subtree:\n")

    # Read once, apply every rename to the in-memory copy, write once. A
    # reference can live in any tree, not just the one holding the declaration,
    # so each rename still sweeps the whole forest.
    sources: dict[Path, str] = {
        path: path.read_text(encoding="utf-8") for path in sorted(args.trees.glob("*.tree"))
    }
    original = dict(sources)
    total_refs = 0
    for collision in allocated:
        touched = 0
        for path, source in sources.items():
            updated, count = rewrite(source, collision.inline_id, collision.new_id)
            if count:
                sources[path] = updated
                touched += count
        total_refs += touched
        print(
            f"  {collision.inline_id} -> {collision.new_id}"
            f"   (inline in {collision.declared_in.name},"
            f" collided with {collision.file_path.name};"
            f" {touched} occurrence(s))"
        )

    edits = {path: text for path, text in sources.items() if text != original[path]}
    print(f"\n{total_refs} occurrence(s) across {len(edits)} file(s).")
    if not args.apply:
        print("Dry run -- pass --apply to write.")
        return 0

    for path, source in edits.items():
        path.write_text(source, encoding="utf-8")
    print(f"Wrote {len(edits)} file(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
