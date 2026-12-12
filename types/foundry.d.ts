/**
 * The slice of the Foundry VTT client API that Backstage uses, checked against
 * the v13 (13.351) and v14 (14.366) sources. Hand-written on purpose: the module
 * touches about a dozen members, supports two generations at once, and a full
 * type package would be a larger dependency than the module itself.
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
  getFlag(scope: string, key: string): unknown;
  unsetFlag(scope: string, key: string): Promise<unknown>;
}

interface FoundryUserUpdate {
  readonly _id: string;
  readonly role?: number;
  readonly flags?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

interface FoundryUserClass {
  updateDocuments(updates: readonly FoundryUserUpdate[]): Promise<unknown>;
}

interface FoundryUsers {
  readonly contents: readonly FoundryUser[];
  readonly documentClass: FoundryUserClass;
  get(id: string): FoundryUser | undefined;
}

interface FoundrySettingConfig<T> {
  readonly name?: string;
  readonly hint?: string;
  readonly scope: "world" | "client";
  readonly config: boolean;
  readonly type: StringConstructor | BooleanConstructor | NumberConstructor;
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
  format(stringId: string, data: Readonly<Record<string, string | number>>): string;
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
  info(message: string): unknown;
  warn(message: string): unknown;
  error(message: string): unknown;
}

interface FoundryUI {
  readonly notifications: FoundryNotifications;
}

interface FoundryHooks {
  once(hook: "init" | "ready", fn: () => void): number;
  /**
   * Render hooks of ApplicationV2 classes. `Settings` (the sidebar tab),
   * `InvitationLinks` and `Players` are all ApplicationV2 in v13 and v14, so
   * `element` is a plain HTMLElement.
   */
  on(
    hook: "renderSettings" | "renderInvitationLinks" | "renderPlayers",
    fn: (app: unknown, element: HTMLElement) => void,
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
