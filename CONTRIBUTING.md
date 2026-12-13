# Contributing

Translations, fixes and new ideas are welcome, as issues or straight as pull
requests. This is a small project kept up in spare time: there is no schedule
and no promise of a quick answer.

## What Backstage tries to stay

- **Small.** One switch: players out, players back in. No overlay, chat
  message, countdown or list of exceptions. A pull request proposing a feature
  is fine; one that fits the points below is the easier to take.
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

`lang/en.json` holds everything Backstage says: three strings. The rest of what
is on screen is Foundry's own text. The two sentences take Foundry's own words
as placeholders, so they follow whichever core translation a table has
installed:

| Placeholder  | Foundry's key        | English        |
| ------------ | -------------------- | -------------- |
| `{player}`   | `USER.RolePlayer`    | Player         |
| `{world}`    | `PACKAGE.Type.world` | World          |
| `{question}` | `COMMON.AreYouSure`  | Are You Sure?  |

A placeholder is filled in as is, in the singular. Where your language needs
another form of the word, write the word out instead; put `{question}` wherever
it reads naturally. To add a language, add `lang/<code>.json` and list it under
`languages` in `module.json`.

A translation needs nothing but the JSON file: no build, and no Foundry install
to check it. Pull requests that only add or update a language are welcome.

The maintainer cannot keep translations up to date. When the English strings
change, the other languages stay as they are until someone sends an update;
Foundry shows the English text for any string a language is missing.

## Building and checking

Requires Node 24 (`mise install` picks it up from `mise.toml`). Everything else
is installed locally.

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
- `npm run build` compiles to `dist/` with `tsc`; there is no bundler.

To try it locally, link this folder into your Foundry data directory as
`Data/modules/backstage` after building.

## Live verification

```sh
cp .env.example .env   # then point it at a Foundry install and a dev data path
npm run verify:live
```

This starts a real Foundry server, logs in several users with headless Chrome,
and checks what unit tests cannot: that the server answers a locked-out player
with 401, that connected players are sent to the join screen, that an Assistant
GM can switch, and that the controls render. It creates and uses its own world
(`backstage-test`) and writes screenshots to `tests/live/shots/`. It needs a
licensed Foundry and Chrome, so it does not run in CI. It is
optional for a pull request: run it if you have a Foundry install, and say in
the pull request if you have not.

The behaviour does not depend on the language, so one run in English is the
check. After changing the wording, `LIVE_LANG=ja npm run verify:live` runs the
same thing in Japanese, to look at the screenshots; it switches the core
translation module on if it is installed. Every run rewrites
`tests/live/shots/index.html`, one page with all screenshots.

## Releasing

Publish a GitHub Release whose tag is the version (`1.2.3` or `v1.2.3`). The
release workflow stamps that version into `module.json`, builds, and attaches
`module.json` and `backstage.zip`. No file needs editing beforehand. The
manifest URL to install from is then
`https://github.com/<owner>/<repo>/releases/latest/download/module.json`.

## Pull requests

- `npm run check` passes. A translation-only pull request does not need it.
- The history uses [Conventional Commits](https://www.conventionalcommits.org/)
  subjects (`feat:`, `fix:`, `docs:`, …). Yours need not: they can be reworded
  on merge.
- Comments are short and say why, where the code cannot.
