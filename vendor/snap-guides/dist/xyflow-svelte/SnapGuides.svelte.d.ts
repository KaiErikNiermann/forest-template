import type { Guide } from "../core/index.js";
interface Props {
    guides: readonly Guide[];
}
declare const SnapGuides: import("svelte").Component<Props, {}, "">;
type SnapGuides = ReturnType<typeof SnapGuides>;
export default SnapGuides;
