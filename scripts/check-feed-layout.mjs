// Run with node scripts/cdp.mjs check-feed-layout against a debug Chrome.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export async function checkFeedLayout(client) {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await client.send("Runtime.evaluate", { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  await evaluate(`document.head.appendChild(document.createElement("style")).textContent = ${JSON.stringify(css)}; void 0`);
  // The same window can have different available widths as side columns close.
  for (const [viewport, width, density, split] of [
    [1600, 900, "compact", false],
    [1600, 1500, "compact", true],
    [1920, 1220, "compact", true],
    [3440, 3300, "comfortable", false],
    [390, 390, "compact", false],
    [390, 390, "comfortable", false],
  ]) {
    await client.send("Emulation.setDeviceMetricsOverride", { width: viewport, height: 900, deviceScaleFactor: 1, mobile: false });
    const measurements = await evaluate(`(() => {
      document.body.innerHTML = '<div class="timeline ${density}" style="width:${width}px"></div>';
      const timeline = document.querySelector(".timeline");
      return [["has-media", "post-image-video-media"], ["has-link", "link-card"], ["has-quote", "quote-card"]]
        .map(([variant, embed]) => {
          timeline.innerHTML = '<article class="post-card ' + variant + '"><header class="post-header">Author</header>' +
            '<p class="post-text">Caption</p><div class="' + embed + '" style="height:200px"></div>' +
            '<footer class="post-actions"><button>1</button></footer></article>';
          const card = timeline.firstElementChild;
          const [header, caption, attachment, actions] = Array.from(card.children, e => e.getBoundingClientRect());
          return { variant, split: attachment.left >= caption.right, stacked: attachment.top >= caption.bottom,
            overflow: card.scrollWidth > card.clientWidth, aligned: actions.left === header.left };
        });
    })()`);
    for (const row of measurements) {
      const context = JSON.stringify({ viewport, width, density, row });
      assert.equal(row.split, split, context);
      assert.equal(row.stacked, !split, context);
      assert.ok(row.aligned && !row.overflow, context);
    }
  }
  console.log("Feed layout passed for 18 combinations of panel width, density and embed type.");
}
