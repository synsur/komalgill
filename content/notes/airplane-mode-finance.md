---
slug: airplane-mode-finance
number: FN 01
title: Finance tools that work in Airplane Mode
date: 2026-12-11
summary: Why SelfAudit parses bank statements and recurring charges locally in the browser instead of asking for bank logins.
---

Most personal finance apps ask for the same thing on screen one: connect your bank through an aggregator, wait for a remote sync, and pay a monthly fee to look at your own transactions.

For common questions like turning a bank PDF into a clean CSV, spotting subscriptions that quietly increased in price, or charting a year of spending, a server adds nothing useful.

## Running the math on your own device

Modern browsers can parse PDFs, normalize CSV exports, detect recurring charges, and draw cashflow charts locally in milliseconds. Keeping everything client-side removes three problems at once:

- **No bank logins:** You do not have to hand over banking credentials or third-party OAuth tokens just to check your own statements.
- **No stored statements:** Files stay in local browser memory and never hit an upload endpoint or database.
- **Near-zero hosting cost:** A static bundle on an edge CDN costs almost nothing to serve, so the core tools can stay free.

## A claim anyone can check in five seconds

Most privacy policies on the web go unread. With [SelfAudit](https://selfaudit.org), the proof is built into how the page behaves: load the site, turn on Airplane Mode (or switch off Wi-Fi), drop in a statement, and run the tool.

If the output still renders and the browser Network tab stays empty, you do not have to take anyone's word for it.

## Where a server actually makes sense

Some features genuinely require a backend, such as payment processing, multi-device sync, or GPU workloads a browser tab cannot run. When one of my apps needs the network, I prefer to say plainly what leaves the device and keep everything else local.
