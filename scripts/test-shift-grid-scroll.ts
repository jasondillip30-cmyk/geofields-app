import assert from "node:assert/strict";

import { scrollShiftGridToNewestColumn } from "../src/app/projects/[projectId]/shift-grid-scroll";

// Scout evidence: last column at x 387-426 on a 390px screen (table min-w 400).
const scroller = { scrollWidth: 426, clientWidth: 390, scrollLeft: 0 };
scrollShiftGridToNewestColumn(scroller);
assert.equal(scroller.scrollLeft, 36);

const alreadyWide = { scrollWidth: 1200, clientWidth: 390, scrollLeft: 0 };
scrollShiftGridToNewestColumn(alreadyWide);
assert.equal(alreadyWide.scrollLeft, 810);

console.log("Shift grid newest-column scroll helper checks passed.");
