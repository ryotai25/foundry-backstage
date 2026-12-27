/** The parts of Foundry's client that the E2E tests reach for in the page. */

interface TestUser {
  readonly id: string;
  readonly name: string;
  readonly role: number;
  update(data: Readonly<Record<string, unknown>>): Promise<unknown>;
  setFlag(scope: string, key: string, value: unknown): Promise<unknown>;
}

declare const game: {
  /** Null until the game data has loaded. */
  readonly user: TestUser | null;
  readonly users: {
    readonly contents: readonly TestUser[];
    readonly documentClass: {
      create(data: Readonly<Record<string, unknown>>): Promise<unknown>;
      updateDocuments(...args: unknown[]): Promise<unknown>;
    };
    getName(name: string): TestUser | undefined;
  };
  readonly settings: {
    get(namespace: string, key: string): unknown;
    set(namespace: string, key: string, value: unknown): Promise<unknown>;
  };
  readonly modules: { get(id: string): { readonly active: boolean } | undefined };
  /** The permission configuration in force: permission name to the roles that hold it. */
  readonly permissions: Readonly<Record<string, readonly number[]>>;
};

declare const Hooks: {
  once(hook: "renderInvitationLinks", fn: () => void): number;
};
