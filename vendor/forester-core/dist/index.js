"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
/** Editor-agnostic Forester logic, shared by every host. See README.md. */
__exportStar(require("./sig.js"), exports);
__exportStar(require("./command-metadata.js"), exports);
__exportStar(require("./meta-keys.js"), exports);
__exportStar(require("./taxa.js"), exports);
__exportStar(require("./completion.js"), exports);
__exportStar(require("./addresses.js"), exports);
__exportStar(require("./tree-writes.js"), exports);
__exportStar(require("./new-tree.js"), exports);
__exportStar(require("./verbatim.js"), exports);
__exportStar(require("./tree-scan.js"), exports);
__exportStar(require("./links.js"), exports);
__exportStar(require("./macros.js"), exports);
__exportStar(require("./macro-index.js"), exports);
__exportStar(require("./rename.js"), exports);
__exportStar(require("./hints.js"), exports);
