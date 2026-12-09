---
name: device-qa
description: Run the LD Taxi device QA (every page × 13 device sizes × DE/EN/SR/RU, Chromium + WebKit, axe WCAG 2.2 AA, overflow, clipped text, 44 px tap targets, images, errors, the Über-uns cut-out) and then review the screenshots with design intent. Use before pushing to main (= live), after any visual change, or when asked to "run the device QA", "check all devices" or "QA the screens".
---

# Device QA (LD Taxi)

Two layers: **automated checks** (they fail the run) and **your judgement pass** on the screenshots. Report both.
Push to `main` is live on GitHub Pages at once, so run this **before** pushing, not after.

## 1. Run the checks

```bash
npm ci && npm run qa:browsers                 # first time only
npm run qa                                    # serves the repo on :4180, full matrix, ~2–4 min
QA_PAGES=home,klosterneuburg npm run qa       # narrow: page ids = home, impressum, <town> (taxi-<town>/)
QA_ENGINES=webkit QA_DEVICES=320,390 npm run qa
QA_URL=http://127.0.0.1:8000 npm run qa       # against a server that is already running
```

Never use port 3001 for anything. Output: `qa-report/SUMMARY.md` (PASS/FAIL + findings grouped by rule),
`qa-report/findings.json`, screenshots in `qa-report/shots/<engine>/<device>-<lang>-<page>-{about,full}.jpg`
(Über-uns section on every home run; full page at 320/390/1440 DE).

What fails the run (`qa/device-qa.cjs`):
- axe WCAG 2.2 AA violations with impact serious/critical (moderate/minor = warning)
- page wider than the viewport; text clipped by its box (long town names like "Klosterneuburg", Cyrillic copy)
- tap targets under 44 × 44 (inline links in running text exempt)
- broken images, console errors, same-origin HTTP errors, `<html lang>` not matching the chosen language
- home: the Über-uns cut-out is loaded, undistorted, inside the screen and not covered when centred

The baseline is **0 fails** (since 2026-12-09), so anything that fails is new. To prove a fail predates your
change, export `HEAD` (`git archive HEAD | tar -x -C <tmp>`), serve it, run with `QA_URL` and compare.
Fix fails at the root (HTML, `css/*.css`, or `tools/build-town-pages.py` for town pages, then regenerate);
never by loosening a check. If a check is wrong, change it in `qa/device-qa.cjs` with a comment and tell Marko.

## 2. Judgement pass

Look at the screenshots for **320 de, 390 sr/ru, 768, 1440 de** (Chromium and WebKit) of what changed:
- The dark site stays one system: yellow `#ffc800` accent, Archivo heads, Inter body.
- The fixed "Jetzt Taxi rufen" bar (≤ 540 px) never hides content you can't scroll past.
- Cyrillic and English copy fit as well as German (buttons don't wrap to 3 lines, heads break sensibly).
- Photos: no squashing, the car isn't cut off; the Über-uns cut-out has clean edges (no paper fringe, Lazar intact).

## 3. Report

Lead with the verdict (push / fix first), then automated fails (rule, page, device, element, fix), judgement
findings with the screenshot path, and what you fixed.

## When it runs

- **CI** (`.github/workflows/ci.yml`): job "Device QA" on every push and PR, report uploaded as an artifact.
- **Monthly audit** (`.github/workflows/monthly-audit.yml`): runs it on the 1st and puts the result in the issue.
- Not a pre-commit hook (too slow; the global `core.hooksPath` belongs to gitleaks).
