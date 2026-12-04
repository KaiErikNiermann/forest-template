/**
 * The page's side of the typing rewrites (src/build/prose/typing.ts): the
 * same change made to the drawn elements, so the block the rewrite names can be
 * opened at once instead of after the rebuild (TASK-1.33.1). Each mirrors its
 * rewrite in the file: a split cuts the element at the caret, a merge joins it to
 * the one before, Tab nests an item under the item before it, Shift+Tab takes it
 * out after the item whose list holds it, with the items after it as its own.
 *
 * Elements made here are marked (respan.ts markMade) for the new spans; each
 * returns false, changing nothing, when the page is not as the rewrite expects.
 */

import { markMade } from "./respan";

const isList = (el: Element | null | undefined): el is HTMLElement => el instanceof HTMLElement && el.matches("ul, ol");

/** A new empty element of `el`'s kind: a copy of its tag and classes, without its span or editing state. */
const sibling = (el: HTMLElement, tag = el.tagName.toLowerCase()): HTMLElement => {
  const made = document.createElement(tag);
  if (tag === el.tagName.toLowerCase()) made.className = el.className;
  made.classList.remove("dev-text-editing");
  markMade(made);
  return made;
};

/**
 * Put `list` at the end of item `li`, after a space when its text ends without
 * one: the source has a line break there, and the editor maps the page's text
 * to the source's only when the two agree on the space between words.
 */
const appendList = (li: HTMLElement, list: HTMLElement): void => {
  const last = li.lastChild;
  if (!(last instanceof Text && /\s$/.test(last.data))) li.append(" ");
  li.append(list);
};

/** Enter: what is after `cut` (a collapsed range in `el`'s own text) goes into a new element right after it. */
export const splitElement = (el: HTMLElement, cut: Range): boolean => {
  if (!cut.collapsed || !el.contains(cut.startContainer)) return false;
  const rest = document.createRange();
  rest.setStart(cut.startContainer, cut.startOffset);
  rest.setEnd(el, el.childNodes.length);
  const second = sibling(el);
  second.append(rest.extractContents());
  el.after(second);
  return true;
};

/** Backspace at the start: `el`'s content joins the element before it, of its kind, and `el` goes. */
export const mergeElement = (el: HTMLElement): boolean => {
  const previous = el.previousElementSibling;
  if (!(previous instanceof HTMLElement) || previous.tagName !== el.tagName) return false;
  previous.append(...el.childNodes);
  previous.normalize();
  el.remove();
  return true;
};

/** Tab: item `li` goes to the end of the list the item before it ends with, else into a new list of its own list's kind. */
export const indentItem = (li: HTMLElement): boolean => {
  const list = li.parentElement;
  const previous = li.previousElementSibling;
  if (!isList(list) || !(previous instanceof HTMLElement) || !previous.matches("li")) return false;
  const last = previous.lastElementChild;
  if (isList(last)) { last.append(li); return true; }
  const made = sibling(list);
  made.append(li);
  appendList(previous, made);
  return true;
};

/**
 * Shift+Tab: item `li` goes right after the item whose list holds it; the items
 * after it in that list go with it, at the end of the list it ends with, else in a
 * new one of that list's kind. A list left empty goes.
 */
export const outdentItem = (li: HTMLElement): boolean => {
  const list = li.parentElement;
  const owner = list?.parentElement;
  if (!isList(list) || !(owner instanceof HTMLElement) || !owner.matches("li") || owner.lastElementChild !== list || !isList(owner.parentElement)) return false;
  const followers = [...list.children].slice([...list.children].indexOf(li) + 1);
  owner.after(li);
  if (followers.length > 0) {
    const last = li.lastElementChild;
    const into = isList(last) ? last : sibling(list);
    into.append(...followers);
    if (into !== last) appendList(li, into);
  }
  if (list.children.length === 0) list.remove();
  return true;
};
