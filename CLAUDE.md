# Backstage

@CONTRIBUTING.md

## For agents

- Run `npm run check` after a change. Run `npm run verify:live` (English) when
  behaviour or the interface changes. Add `LIVE_LANG=ja` only when wording or
  looks change. It starts and stops its own Foundry servers and headless Chrome.
- After a change in `tests/live/`, also run `npm --prefix tests/live run check`.
- Before adding a string, a CSS rule or a class, look in Foundry's own
  `lang/en.json`, `public/css/foundry2.css` and templates for one to use.
- Publishing a release and submitting to Foundry's package list are the
  maintainer's to do.
