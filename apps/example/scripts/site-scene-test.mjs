// Test-only response rewriting. The served production files remain unchanged.
import assert from "node:assert/strict";

export async function rewriteSceneModule(page, rewrite) {
  const result = { applied: 0, errors: [] };
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (!/\/experience-scene-[a-f0-9]+\.js$/.test(new URL(request.url()).pathname)) {
      void request.continue().catch(() => {});
      return;
    }
    void (async () => {
      try {
        const response = await fetch(request.url());
        assert(response.ok, "Production scene module must load");
        const original = await response.text();
        const body = rewrite(original);
        assert.notEqual(body, original, "Requested test substitution must reach the real scene module");
        result.applied++;
        await request.respond({ status: 200, contentType: "application/javascript", body });
      } catch (error) {
        result.errors.push(String(error));
        await request.abort().catch(() => {});
      }
    })();
  });
  return result;
}
