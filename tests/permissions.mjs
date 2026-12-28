// Exercise the real consent UI for scenarios that need optional features.
// No stored grants or test-only switches in the application.
export async function grant(page, ...scopes) {
  for (const scope of scopes) {
    if (scope !== "models") await page.locator("#enable-" + scope).click();
    await page.locator("#permission-check").check();
    await page.locator("#permission-accept").click();
    await page.locator("#permission-dialog").waitFor({state:"detached"});
  }
}
