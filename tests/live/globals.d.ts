/** What the live tests reach for in the page, on top of the slice the module uses (types/foundry.d.ts). */
interface FoundryUser {
  update(data: Readonly<Record<string, unknown>>): Promise<unknown>;
  setFlag(scope: string, key: string, value: unknown): Promise<unknown>;
}

interface FoundryUserClass {
  create(data: Readonly<Record<string, unknown>>): Promise<unknown>;
}

interface FoundryUsers {
  getName(name: string): FoundryUser | undefined;
}

interface FoundryGame {
  readonly ready: boolean;
  readonly modules: { get(id: string): { readonly active: boolean } | undefined };
  /** The permission configuration in force: permission name to the roles that hold it. */
  readonly permissions: Readonly<Record<string, readonly number[]>>;
}

interface FoundryHooks {
  once(hook: "renderInvitationLinks", fn: () => void): number;
}
