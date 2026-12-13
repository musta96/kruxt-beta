import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const require = createRequire(new URL("../../../package.json", import.meta.url));
const { build } = createRequire(require.resolve("vite"))("esbuild");

for (const [app, valid, invalid] of [
  ["admin", "/members?invite=1&gymId=sample", "/tenants"],
  ["platform", "/tenants", "/preview?gymId=sample"],
]) {
  test(`${app} consumes the fragment once under StrictMode and redirects only to its own routes`, async t => {
    const bundle = await build({
      stdin: {
        resolveDir: fileURLToPath(new URL(`../../${app}/`, import.meta.url)),
        loader: "tsx",
        contents: `
          import { StrictMode } from "react";
          import { createRoot } from "react-dom/client";
          import Entry from "./src/app/workspace-entry/page";
          window.calls = [];
          createRoot(document.querySelector("main")).render(<StrictMode><Entry /></StrictMode>);
        `,
      },
      bundle: true, write: false, jsx: "automatic",
      define: { "process.env.NODE_ENV": '"development"', "process.env.NEXT_PUBLIC_SUPABASE_URL": '""' },
      plugins: [{
        name: "local-fixtures",
        setup(builder) {
          builder.onResolve({ filter: /^(?:@kruxt\/ui\/workspace-session|@\/services\/supabase-client)$/ },
            args => ({ path: args.path, namespace: "fixture" }));
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: `
            export function createAdminSupabaseClient() {}
            export function createPlatformSupabaseClient() {}
            export const getAdminSupabasePublicConfig = () => ({});
            export function receiveWorkspace({ win, workspace, onComplete }) {
              win.calls.push([workspace, win.location.hash]);
              win.history.replaceState(null, "", win.location.pathname);
              win.complete = onComplete;
              return () => { win.complete = null; };
            }
          ` }));
        },
      }],
    });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<main></main>" }));
    const origin = "https://workspace.invalid";
    for (const path of [invalid, valid]) {
      await page.goto(origin + "/workspace-entry#binding");
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.waitForFunction(() => window.complete, null, { timeout: 3000 });
      assert.deepEqual(await page.evaluate(() => window.calls), [[app, "#binding"]]);
      await page.evaluate(next => window.complete(next), path);
      if (path === invalid) {
        await page.getByRole("alert").waitFor({ timeout: 3000 });
        assert.equal(page.url(), origin + "/workspace-entry");
      } else {
        await page.waitForURL(origin + valid, { timeout: 3000 });
      }
    }
  });
}
