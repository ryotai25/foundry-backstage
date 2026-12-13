/**
 * A minimal Chrome DevTools Protocol driver: no dependencies, Node's built-in
 * WebSocket. It starts its own headless Chrome with a throwaway profile, and
 * gives each page its own browser context so several users can be logged in to
 * Foundry at once.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME_CANDIDATES = [
  process.env["CHROME_BIN"],
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter((path): path is string => typeof path === "string" && path.length > 0);

type Json = string | number | boolean | null | undefined | readonly Json[] | { readonly [key: string]: Json };

interface Pending {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
}

export interface Page {
  nav(url: string): Promise<void>;
  /** Run a function in the page. It is sent as source text, so it cannot close over anything. */
  eval<Args extends readonly Json[], Result>(fn: (...args: Args) => Result, ...args: Args): Promise<Awaited<Result>>;
  shot(path: string): Promise<void>;
}

export interface Browser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown, what: string): string {
  if (typeof value !== "string") throw new Error(`CDP: expected ${what} to be a string`);
  return value;
}

export async function launchBrowser(port: number): Promise<Browser> {
  const binary = CHROME_CANDIDATES.find((path) => existsSync(path));
  if (binary === undefined) throw new Error("Chrome not found. Set CHROME_BIN to its executable.");

  const profile = mkdtempSync(join(tmpdir(), "backstage-live-"));
  const chrome: ChildProcess = spawn(
    binary,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--window-size=1280,800",
      "--no-first-run",
      "--disable-gpu-sandbox",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let wsUrl: string | undefined;
  for (let i = 0; i < 50 && wsUrl === undefined; i++) {
    try {
      const version = asRecord(await (await fetch(`http://127.0.0.1:${port}/json/version`)).json());
      wsUrl = asString(version["webSocketDebuggerUrl"], "webSocketDebuggerUrl");
    } catch {
      await sleep(200);
    }
  }
  if (wsUrl === undefined) {
    chrome.kill();
    throw new Error(`Chrome's debugger did not come up on port ${port}`);
  }

  const socket = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => {
      resolve();
    });
    socket.addEventListener("error", () => {
      reject(new Error("Could not connect to Chrome's debugger"));
    });
  });

  let nextId = 0;
  const pending = new Map<number, Pending>();
  socket.addEventListener("message", (event) => {
    const message = asRecord(JSON.parse(String(event.data)));
    const id = message["id"];
    if (typeof id !== "number") return;
    const waiter = pending.get(id);
    if (!waiter) return;
    pending.delete(id);
    const error = message["error"];
    if (error !== undefined) waiter.reject(new Error(asString(asRecord(error)["message"], "error.message")));
    else waiter.resolve(asRecord(message["result"]));
  });

  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    });

  const browser: Browser = {
    newPage: async () => {
      const context = await send("Target.createBrowserContext");
      const target = await send("Target.createTarget", {
        url: "about:blank",
        browserContextId: asString(context["browserContextId"], "browserContextId"),
      });
      const attached = await send("Target.attachToTarget", {
        targetId: asString(target["targetId"], "targetId"),
        flatten: true,
      });
      const session = asString(attached["sessionId"], "sessionId");
      await send("Page.enable", {}, session);
      await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false }, session);

      async function evaluate<Args extends readonly Json[], Result>(
        fn: (...args: Args) => Result,
        ...args: Args
      ): Promise<Awaited<Result>> {
        const expression = `(${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(",")})`;
        const response = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session);
        const exception = response["exceptionDetails"];
        if (exception !== undefined) {
          const details = asRecord(exception);
          const description = asRecord(details["exception"])["description"];
          throw new Error(typeof description === "string" ? description : JSON.stringify(details));
        }
        // The value crossed a JSON boundary; the caller's function type says what it is.
        return asRecord(response["result"])["value"] as Awaited<Result>;
      }

      const page: Page = {
        nav: async (url) => {
          await send("Page.navigate", { url }, session);
          await sleep(1500);
        },
        eval: evaluate,
        shot: async (path) => {
          const response = await send("Page.captureScreenshot", { format: "png" }, session);
          writeFileSync(path, Buffer.from(asString(response["data"], "screenshot data"), "base64"));
        },
      };
      return page;
    },

    close: async () => {
      try {
        await send("Browser.close");
      } catch {
        // The connection can drop before the reply arrives; the browser is closing either way.
      }
      socket.close();
      chrome.kill();
      await sleep(300);
      rmSync(profile, { recursive: true, force: true });
    },
  };
  return browser;
}
