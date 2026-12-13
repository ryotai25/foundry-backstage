# Backstage

@CONTRIBUTING.md

## For agents

- Run `npm run check` after a change. Run `npm run verify:live` (English) when
  behaviour or the interface changes. Add `LIVE_LANG=ja` only when wording or
  looks change. It starts a Foundry server and headless Chrome on this machine:
  stop only what it started.
- Before adding a string, a CSS rule or a class, look in Foundry's own
  `lang/en.json`, `public/css/foundry2.css` and templates for one to use.
- Publishing a release and submitting to Foundry's package list are the
  maintainer's to do.
