"use strict";
/**
 * What a new tree contains and how another tree includes it, for every host that
 * creates trees. Allocation is `nextAddress` (addresses.ts) or `forester new`; this
 * fills in the frontmatter and body.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.treeDate = treeDate;
exports.newTreeContent = newTreeContent;
exports.transcludeSource = transcludeSource;
/** `now` as the ISO 8601 date a tree's `\date` takes: seconds precision, UTC. */
function treeDate(now) {
    return now.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
/**
 * `stub` (what `forester new` or a template wrote, possibly empty) with the fields it
 * lacks appended: date, then author and a blank line, then taxon, title and a blank
 * line, then the body. A field the stub already has is left as the template wrote it.
 */
function newTreeContent(stub, fields) {
    let text = stub;
    if (!text.includes('\\date')) {
        text += `\\date{${fields.date}}\n`;
    }
    if (!text.includes('\\author') && fields.author) {
        text += `\\author{${fields.author}}\n\n`;
    }
    if (!text.includes('\\taxon') && fields.taxon) {
        text += `\\taxon{${fields.taxon}}\n`;
    }
    if (!text.includes('\\title') && fields.title) {
        text += `\\title{${fields.title}}\n\n`;
    }
    if (fields.body !== undefined && fields.body.length > 0) {
        text += fields.body.join('\n\n');
    }
    return text;
}
/** The source that transcludes the tree at `address`, on a line of its own. */
function transcludeSource(address) {
    return `\\transclude{${address}}\n`;
}
