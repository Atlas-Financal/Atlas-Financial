'use strict';
/* plan.js as the page runs it: the previous page's script, followed by the Stack start-up file that now holds what
 * plan.js shares with the Stack page (public/stack-boot.js, C1 S5). Suites that read plan.js as text, or run it in a
 * vm, take it through withBoot so the moved settlement gate, cash panel and boot call are still there. Retires with
 * plan.js at S7. */
const fs = require('fs');
const path = require('path');

const BOOT = path.join(__dirname, '..', '..', 'public', 'stack-boot.js');
const bootSource = () => fs.readFileSync(BOOT, 'utf8');
const withBoot = planText => planText + '\n' + bootSource();

module.exports = { withBoot, bootSource };
