/**
 * The slice of the Foundry VTT client API that Backstage uses, checked against
 * the v14 (14.366) source. Hand-written on purpose: the module
 * touches about a dozen members, and a full type package would be a larger
 * dependency than the module itself.
 *
 * Everything here is a global script declaration (no imports or exports).
 */

interface FoundryUser {
  readonly id: string;
  readonly name: string;
  readonly role: number;
  /** True for Assistant GM and above. */
  readonly isGM: boolean;
  can(action: string): boolean;
}

interface FoundryUserUpdate {
  readonly _id: string;
  readonly role?: number;
}

interface FoundryUserClass {
  updateDocuments(updates: readonly FoundryUserUpdate[]): Promise<unknown>;
}

interface FoundryUsers {
  readonly contents: readonly FoundryUser[];
  readonly documentClass: FoundryUserClass;
}

interface FoundrySettingConfig<T> {
  readonly scope: "world" | "client";
  readonly config: boolean;
  readonly type: StringConstructor | ObjectConstructor;
  readonly default: T;
  readonly onChange?: (value: unknown) => void;
}

interface FoundrySettings {
  register<T>(namespace: string, key: string, config: FoundrySettingConfig<T>): void;
  get(namespace: string, key: string): unknown;
  set(namespace: string, key: string, value: unknown): Promise<unknown>;
}

interface FoundryLocalization {
  localize(stringId: string): string;
  /** Fills `{name}` placeholders. The result is plain text, not escaped. */
  format(stringId: string, data: Readonly<Record<string, string>>): string;
}

interface FoundryGame {
  /** Null until the game data has loaded. */
  readonly user: FoundryUser | null;
  readonly users: FoundryUsers;
  readonly settings: FoundrySettings;
  readonly i18n: FoundryLocalization;
  readonly world: { readonly id: string };
}

interface FoundryNotifications {
  /** The message is escaped before display. */
  error(message: string): unknown;
  warn(message: string): unknown;
}

interface FoundryUI {
  readonly notifications: FoundryNotifications;
}

interface FoundryHooks {
  once(hook: "init" | "ready", fn: () => void): number;
  /**
   * Render hooks of ApplicationV2 classes: `element` is a plain HTMLElement.
   */
  on(
    hook: "renderInvitationLinks" | "renderPlayers",
    fn: (app: unknown, element: HTMLElement) => void,
  ): number;
  /** Fires on every client when a world setting changes. `key` is `<namespace>.<name>`. */
  on(
    hook: "updateSetting",
    fn: (setting: { readonly key: string; readonly value: unknown }, changes: unknown, options: unknown, userId: string) => void,
  ): number;
}

interface FoundryFilePicker {
  /**
   * Resolves to the response object on success. On failure it resolves (not
   * rejects) to `false`, `undefined` or `{}` depending on the failure.
   */
  upload(
    source: "data",
    path: string,
    file: File,
    body: Readonly<Record<string, string>>,
    options: { readonly notify: boolean },
  ): Promise<unknown>;
}

interface FoundryDialogV2 {
  /** Resolves to true for yes, false for no, null when dismissed (with `rejectClose: false`). */
  confirm(config: {
    readonly window: { readonly title: string };
    readonly content: string;
    readonly rejectClose: boolean;
  }): Promise<unknown>;
}

declare const game: FoundryGame;
declare const ui: FoundryUI;
declare const Hooks: FoundryHooks;
declare const foundry: {
  readonly applications: {
    readonly api: { readonly DialogV2: FoundryDialogV2 };
    readonly apps: { readonly FilePicker: { readonly implementation: FoundryFilePicker } };
  };
};
