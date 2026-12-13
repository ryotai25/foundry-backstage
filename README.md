# Backstage

A [Foundry VTT](https://foundryvtt.com) module that keeps players out of a world
while the GM prepares, and lets them back in with one click.

The lockout is enforced by the Foundry server. Backstage does not draw an
overlay over the canvas or ask the player's browser to log itself out: while a
world is in prep, the server answers a player's login with an error, exactly as
it does for a banned user.

- Foundry VTT v14
- No dependencies, no sockets, no network requests
- English and Japanese

日本語の説明は[下](#日本語)にあります。

## Use

Enable the module. Backstage adds no window or menu entry of its own. Assistant
Gamemasters and Gamemasters get one more row at the bottom of the **Invitation
Links** window (Settings sidebar → Game Access): a **Prep Mode** checkbox.

- Tick it, confirm, and every user below Assistant Gamemaster loses access to
  the World. Players who are connected are returned to the login screen by
  Foundry itself.
- Untick it and everyone gets their role back.

The Players list carries the same checkbox when it is expanded. Collapsed, as it
is during play, it shows nothing while the world is open and "Prep Mode" during prep.

## How it works

Foundry refuses to let a user with the role **None** join a world. Backstage
uses that and nothing else.

Ticking **Prep Mode** sets the role of every Player and Trusted Player to None, and
remembers the previous roles in a world setting. Unticking it sets the
remembered roles back and clears the record.

Rules it follows:

- Assistant Gamemasters and Gamemasters are never changed.
- Users whose role was already None are never changed, so someone you banned
  stays banned after you open the world.
- All roles are written in one batch, and the state is only recorded after the
  server has accepted them.
- If you change a locked user's role by hand during prep, your change wins.
- The remembered roles are kept where players cannot write. Nothing a user can
  edit on their own record decides what role they get back, and a remembered
  role is only ever Player or Trusted Player.

## State file

On every switch Backstage also writes `backstage.json` into the world's folder
(`Data/worlds/<world id>/backstage.json`):

```json
{
  "schema": 1,
  "module": "backstage",
  "world": "my-world",
  "state": "prep",
  "changedAt": "2026-12-13T01:02:03.000Z"
}
```

`state` is `"open"` or `"prep"`; more values may be added later, so treat an
unknown value as "not open". The file does not exist until the first switch.

It is there for tooling that reads the data directory while the world is not
running (a reverse proxy that shows a "back soon" page, for example). Failing
to write the file never stops a switch.

Note that Foundry serves the world folder over HTTP, so the file is readable by
anyone who can reach your server. It contains nothing beyond what is shown above.

## Things to know

- Disabling the module in Manage Modules during Prep Mode ends Prep Mode first.
  **If the module is removed another way (uninstalled from the setup screen,
  its folder deleted), players stay locked out.** To recover without the
  module, set the roles back by hand in User Management.
- Users created during Prep Mode can log in. To include them, untick it and tick it
  again.
- Backstage edits user roles and world settings. Gamemasters may always do
  both. An Assistant Gamemaster whose permission to modify settings has been
  taken away does not get the checkbox.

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

## Development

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

### Live verification

```sh
cp .env.example .env   # then point it at a Foundry install and a dev data path
npm run verify:live
```

This starts a real Foundry server, logs in several users with headless Chrome,
and checks what unit tests cannot: that the server answers a locked-out player
with 401, that connected players are sent to the join screen, that an Assistant
GM can switch, and that the controls render. It creates and uses its own world
(`backstage-test`) and writes screenshots to `tests/live/shots/`. It needs a
licensed Foundry and Chrome, so it does not run in CI.

The behaviour does not depend on the language, so one run in English is the
check. After changing the wording, `LIVE_LANG=ja npm run verify:live` runs the
same thing in Japanese, to look at the screenshots; it switches the core
translation module on if it is installed. Every run rewrites
`tests/live/shots/index.html`, one page with all screenshots.

### Releasing

Publish a GitHub Release whose tag is the version (`1.2.3` or `v1.2.3`). The
release workflow stamps that version into `module.json`, builds, and attaches
`module.json` and `backstage.zip`. No file needs editing beforehand. The
manifest URL to install from is then
`https://github.com/<owner>/<repo>/releases/latest/download/module.json`.

## License

[MIT](LICENSE)

---

## 日本語

GM が準備している間、プレイヤーをワールドに入れないようにする module です。
チェック 1 つで切り替えられます。

ログインを止めるのは Foundry のサーバーです。画面に覆いをかぶせる方式でも、
プレイヤーのブラウザに自分でログアウトさせる方式でもありません。準備中モードでは、
プレイヤーのログインをサーバーが BAN されたユーザーと同じ扱いで断ります。

### 使い方

独自の窓やメニューは足しません。module を有効にすると、アシスタント GM と
ゲームマスターには、招待リンクの窓(設定サイドバー → アクセス)のいちばん下に
1 行増え、「準備中モード」のチェックボックスが出ます。

- チェックを入れて確認に答えると、アシスタントGM未満の全員がこのワールドに
  アクセスできなくなります
- チェックを外すと、全員の役割が元に戻ります

プレイヤー一覧を展開したときにも同じチェックボックスが出ます。畳んだ状態では、
開放中は何も出ず、準備中モードの間だけ「準備中モード」と出ます。

### 仕組み

Foundry はロールが「なし」のユーザーをワールドに入れません。Backstage は
プレイヤーとトラステッドプレイヤーのロールを「なし」にし、元のロールを
ワールド設定に覚えておき、開放するときに戻します。プレイヤーが書き換えられる場所には保存しません。

- アシスタント GM とゲームマスターは変更しません
- もともと「なし」だったユーザーは変更しません(開放しても BAN のままです)
- 準備中モードの間に手でロールを変えたユーザーは、その変更を優先します

### 注意

- 準備中モードのまま「モジュール管理」で module を無効にすると、先に準備中モードが
  解除されます。**それ以外の方法で module を外した場合(セットアップ画面からの
  アンインストール、フォルダの削除)は、プレイヤーはログインできないままです。**
  module なしで戻すには、ユーザー管理でロールを手で設定します
- 切り替えのたびに、状態を `Data/worlds/<ワールド ID>/backstage.json` に
  書き出します
