/* Edition 01 — Assembly. One script, home page only; every page reads and works without it. */

import { startHero, showStill } from './hero.js';
import { startContact } from './contact.js';

let live = false;
try { live = startHero(); } catch (err) { live = false; }
if (!live) showStill();
startContact();
