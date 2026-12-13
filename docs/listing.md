# Listing description

The text for Backstage's page on foundryvtt.com. The Japanese is the original;
the English is its translation and is what gets submitted. `description` in
`module.json` is the first paragraph, shortened.

## 日本語

GM が準備中モードにすると、プレイヤーはワールドにログインできなくなり、解除すると
元に戻ります。ログインを断るのは Foundry のサーバーです。アシスタントGM 以上は
そのまま入れます。

- 招待リンクの窓と、展開したプレイヤー一覧に「準備中モード」のチェックボックスが
  1 つ増えます。独自の窓やメニューは足しません。
- 接続中のプレイヤーは、Foundry によってログイン画面に戻されます。
- もともと BAN されていたユーザーは、解除しても BAN のままです。
- 準備中モードの間に GM が手で変えたロールは、そのまま残ります。
- 依存する module なし、socket なし、外部への通信なし。Foundry v14 用です。

## English

Switch a world to Prep Mode and players can no longer log in to it; switch it
off and they are back. It is the Foundry server that refuses the login.
Assistant Gamemasters and above stay in.

- Adds one Prep Mode checkbox, to the Invitation Links window and to the
  expanded Players list. No window or menu of its own.
- Players who are connected are returned to the login screen by Foundry.
- Users who were already banned stay banned afterwards.
- A role a GM changes by hand during Prep Mode is kept.
- No dependencies, no sockets, no network requests. For Foundry v14.
