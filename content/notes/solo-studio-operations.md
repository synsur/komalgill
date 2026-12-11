---
slug: solo-studio-operations
number: FN 03
title: Maintaining seven software products solo
date: 2026-12-11
summary: Small deterministic checks, explicit holds, and one shared project interface for keeping multiple apps from quietly drifting.
---

Building one app takes product focus. Maintaining seven native apps and browser utilities at the same time mostly comes down to catching quiet drift before it compounds.

Left alone, small failures pile up without making noise: a scheduled job starts erroring weeks ago, a live site falls behind its repository, or a forgotten task sits half-finished while you are deep in another release.

## One uniform interface across every repo

The change that helped most across my studio was making every project expose the same small CLI contract: current health, items waiting on a decision, dry-run execution by default, and an audit log of any external write.

Once every project answers the same five commands, checking the whole studio takes thirty seconds instead of remembering seven different folder layouts and scripts.

## Keep "paused" separate from "broken"

Two small rules removed most of the noise:

- **Holds fail closed:** When a site or pipeline has an unresolved bug, a hold blocks any automated publish or spend action until the underlying issue is fixed.
- **Shelving is intentional:** Setting a project aside takes it off the daily queue without lighting up warnings. Mixing "not active this month" with "something broke" makes you stop trusting alerts.

## Enforce rules in code, not docs

Written checklists drift as soon as you get busy. Anything that actually guards quality (content schemas, CSP headers, link checks, dry-run gates, job heartbeats) belongs in small, deterministic code that fails loudly when something breaks.
