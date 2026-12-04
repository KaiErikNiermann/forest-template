/**
 * What the vendored graph view lacks for `?focus=<tree>` (TASK-1.31.3): it
 * highlights the focused tree's neighbourhood (`mountGraph({ focus })`) but
 * neither marks which drawn node is the focused one nor moves the view to it.
 * This side does both from the outside, and only when the address names a
 * focus:
 *
 *  - every drawn node gets `data-id` (its tree's address, from the datum d3
 *    binds to the element), and the focused one `data-focused="true"`;
 *  - the view is panned, through the zoom behaviour's own mouse handlers (a
 *    synthetic drag on the svg), to keep that node in the middle while the
 *    force layout settles. A real pointer or wheel on the graph ends it.
 */

/** How long the node is kept in the middle, ms: the layout settles well within it. */
const FOLLOW_MS = 8000;

/** The tree address d3 bound to a drawn node's element. */
const datumId = (el: Element): string | null => (el as Element & { __data__?: { id?: unknown } }).__data__?.id as string | undefined ?? null;

const centreOf = (rect: DOMRect): { x: number; y: number } => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });

/**
 * What d3-selection keeps on a node for each listener it set (`selection.on`), by the type and name of
 * `on("click.drag", …)`: enough to take one off again.
 */
interface D3Listener { readonly type: string; readonly name: string; readonly listener: EventListener; readonly options: AddEventListenerOptions }

/**
 * Take away the click guard that d3-drag leaves on the window after a drag that moved. It is there to keep the click
 * that ends a real drag from reaching the page, and d3 removes it with a `setTimeout(0)` of its own. Our drag is
 * synthetic and repeats every frame, so under load a click from outside (a person's, a test's) arrives between a
 * frame's drag and that timer and is swallowed (`stopImmediatePropagation` on the window, in the capture phase).
 */
const dropClickGuard = (): void => {
  const held = (window as Window & { __on?: D3Listener[] }).__on;
  if (held === undefined) return;
  for (const entry of held.filter((o) => o.type === "click" && o.name === "drag")) {
    window.removeEventListener(entry.type, entry.listener, entry.options);
  }
  (window as Window & { __on?: D3Listener[] }).__on = held.filter((o) => !(o.type === "click" && o.name === "drag"));
};

/** Drag the view by (dx, dy) screen px with the zoom behaviour's own mouse handlers. */
const pan = (svg: Element, from: { x: number; y: number }, dx: number, dy: number): void => {
  const init = (x: number, y: number): MouseEventInit => ({ bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 });
  svg.dispatchEvent(new MouseEvent("mousedown", init(from.x, from.y)));
  window.dispatchEvent(new MouseEvent("mousemove", init(from.x + dx, from.y + dy)));
  window.dispatchEvent(new MouseEvent("mouseup", init(from.x + dx, from.y + dy)));
  dropClickGuard();
};

/** Mark the node of tree `id` and keep it centred; does nothing when the graph has no such node. */
export const focusNode = (root: HTMLElement, id: string): void => {
  const nodes = [...root.querySelectorAll<SVGGElement>("g.fgv-node")];
  for (const el of nodes) {
    const nodeId = datumId(el);
    if (nodeId !== null) el.dataset["id"] = nodeId;
  }
  const target = nodes.find((el) => el.dataset["id"] === id);
  const svg = root.querySelector(".fgv-svg");
  if (target === undefined || svg === null) return;
  target.dataset["focused"] = "true";

  let following = true;
  const stop = (event: Event): void => { if (event.isTrusted) following = false; };
  svg.addEventListener("pointerdown", stop, true);
  svg.addEventListener("wheel", stop, true);
  const until = performance.now() + FOLLOW_MS;
  const step = (): void => {
    if (!following || performance.now() > until) return;
    const box = centreOf(svg.getBoundingClientRect());
    const at = centreOf((target.querySelector("circle") ?? target).getBoundingClientRect());
    if (Math.hypot(box.x - at.x, box.y - at.y) > 1) pan(svg, box, box.x - at.x, box.y - at.y);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
};
