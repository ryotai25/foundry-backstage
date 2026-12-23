# Contributing

Translations, fixes and new ideas are welcome, as issues or straight as pull
requests. This is a small project kept up in spare time: there is no schedule
and no promise of a quick answer.

## What Backstage tries to stay

- **Small.** One switch: players out, players back in. No overlay, chat
  message, countdown or list of exceptions. A pull request proposing a feature
  is fine. One that fits the points below is easier to take.
- **Enforced by Foundry's server.** Players are kept out by their role, not by
  anything drawn on their screen.
- **Leaning on core.** Words, layout classes and colours come from Foundry
  wherever it has them, so the module follows core's translations and themes.
  Its own strings and CSS rules are the few that core has no equivalent for.
- **Self-contained.** No runtime dependencies, no sockets, no network requests,
  and no string put into the page as HTML.
- **Strictly typed.** No `any`, and in `src/` no type assertions to get past
  the checker.
- **Foundry v14.**

## Translating

`lang/en.json` holds everything Backstage says. The rest of what is on screen
is Foundry's own text. The Prep Mode sentences take Foundry's own words as
placeholders, so they follow whichever core translation a table has installed:

| Placeholder  | Foundry's key        | English        |
| ------------ | -------------------- | -------------- |
| `{player}`   | `USER.RolePlayer`    | Player         |
| `{world}`    | `PACKAGE.Type.world` | World          |
| `{question}` | `COMMON.AreYouSure`  | Are You Sure?  |

A placeholder is filled in as is, in the singular. Where your language needs
another form of the word, write the word out instead. Put `{question}` wherever
it reads naturally. `{file}` in the warning is the state file's name. To add a
language, add `lang/<code>.json` and list it under
`languages` in `module.json`.

A translation needs nothing but the JSON file: no build, and no Foundry install
to check it. Pull requests that only add or update a language are welcome.

The maintainer cannot keep translations up to date. When the English strings
change, the other languages stay as they are until someone sends an update.
Foundry shows the English text for any string a language is missing.

## Building and checking

Requires Node 24 (with [mise](https://mise.jdx.dev/), `mise install` picks it
up). Everything else is installed locally by `npm install`. Nothing is global.

```sh
npm install
npm run check   # typecheck, lint, test, build
```

- `src/core.ts` holds the decisions (who to lock, whose role to restore) as pure
  functions.
- `src/module.ts` connects them to Foundry.
- `types/foundry.d.ts` declares the handful of Foundry APIs the module calls.
- `tests/unit/` runs under Node's built-in test runner; `tests/live/` is the
  live verification below.
- `npm run build` compiles to `dist/` with `tsc`. There is no bundler.

To try it locally, link this folder into your Foundry data directory as
`Data/modules/backstage` after building.

## Live verification

`tests/live/` runs on foundry-live-test, which starts a real Foundry server on a
throwaway world and drives it with Playwright. It is a package of its own, so
nothing above needs it. The tool is not published yet: `tests/live/package.json`
expects its repository in a folder next to this one, built with `npm run build`.
Register a Foundry zip and a signed license with it once, as its README says.

```sh
npm --prefix tests/live install
npm run verify:live
```

It logs in several users with headless Chrome and checks what unit tests cannot:
that the server answers a locked-out player with 401, that connected players are
sent to the join screen, that an Assistant GM can switch, that prep outlasts a
server restart, and that the controls render. It needs a licensed Foundry and
Chrome, so it does not run in CI. It is optional for a pull request: run it if
you have a Foundry install, and say in the pull request if you have not.

Arguments after `--` go to the tool and to Playwright:
`npm run verify:live -- --foundry 14.370 --grep restart` runs one test on that
build. A test that fails leaves screenshots and the server log in
`tests/live/test-results/`.
After a change to the tests themselves, `npm --prefix tests/live run check`
checks their types and lint.

The behaviour does not depend on the language, so one run in English is the
check. After changing the wording or the looks, run it in Japanese and step
through the screens in the recorded trace:

```sh
LIVE_LANG=ja npm run verify:live -- --trace on
tests/live/node_modules/.bin/playwright show-trace tests/live/test-results/<test>/trace.zip
```

This needs the module that translates Foundry itself: see `.env.example`.

## Releasing

Publish a GitHub Release whose tag is the version (`1.2.3` or `v1.2.3`). The
release workflow stamps that version into `module.json`, builds, and attaches
`module.json` and `backstage.zip`. No file needs editing beforehand. The
manifest URL to install from is then
`https://github.com/<owner>/<repo>/releases/latest/download/module.json`.

The workflow then registers the release with Foundry's package list, if the
repository has the secret `FOUNDRY_RELEASE_TOKEN` (the package's "Package
Release Token" from its edit page on foundryvtt.com). Without the secret that
step does nothing. To try it without saving anything, run the workflow by hand
with the tag of a published release.

## Pull requests

- `npm run check` passes. A translation-only pull request does not need it.
- Comments are short and say why, where the code cannot.
