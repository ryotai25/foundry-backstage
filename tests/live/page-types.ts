/**
 * What the live checks reach for inside the Foundry page, beyond the slice the
 * module itself uses (types/foundry.d.ts). Type-only: functions passed to
 * `page.eval` are sent as source text and see these as real globals.
 */
export interface LiveUser {
  readonly id: string;
  readonly name: string;
  readonly role: number;
  readonly flags: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;
  update(data: Readonly<Record<string, unknown>>): Promise<unknown>;
  setFlag(scope: string, key: string, value: unknown): Promise<unknown>;
}

export interface LiveGlobals {
  readonly game?: {
    readonly ready: boolean;
    readonly release: { readonly generation: number; readonly build: number };
    readonly user: LiveUser;
    readonly users: {
      readonly contents: readonly LiveUser[];
      readonly documentClass: {
        create(data: Readonly<Record<string, unknown>>): Promise<unknown>;
        deleteDocuments(ids: readonly string[]): Promise<unknown>;
      };
      getName(name: string): LiveUser | undefined;
    };
    /** The permission configuration in force: permission name to the roles that hold it. */
    readonly permissions: Readonly<Record<string, readonly number[]>>;
    readonly modules: { get(id: string): { readonly active: boolean } | undefined };
    readonly settings: {
      get(namespace: string, key: string): unknown;
      set(namespace: string, key: string, value: unknown): Promise<unknown>;
    };
  };
  readonly ui?: {
    readonly sidebar?: { changeTab(tab: string, group: string): unknown; expand?(): unknown };
  };
  readonly foundry: {
    readonly applications: {
      readonly sidebar: { readonly apps: { readonly InvitationLinks: new () => { render(options: { force: boolean }): Promise<unknown> } } };
    };
  };
  backstageJoinStatus?: number;
}
