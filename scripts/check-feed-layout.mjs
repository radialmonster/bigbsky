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
  for (const width of [390, 1600, 3440]) {
    const height = width === 390 ? 844 : 1080;
    await client.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const metrics = await evaluate(`(() => {
      document.body.innerHTML = '<div class="timeline comfortable"><article class="post-card has-media">' +
        '<div class="image-grid count-1"><img></div><div class="quote-card">' +
        '<div class="image-grid quote-images count-1"><img></div>' +
        '<div class="link-card quote-link-card"><a><img><strong>Example</strong></a></div>' +
        '<div class="video-card quote-video-card"></div></div></article></div>' +
        '<div class="timeline media"><article class="post-card has-media"><div class="image-grid count-1"><img></div></article></div>';
      const css = selector => getComputedStyle(document.querySelector(selector));
      return {
        min: [".comfortable .image-grid img", ".quote-images img", ".quote-link-card", ".quote-video-card", ".media img"]
          .map(selector => parseFloat(css(selector).minHeight)),
        columns: css(".quote-link-card > a").gridTemplateColumns.split(" "),
        overflow: [...document.querySelectorAll(".post-card,.quote-card,.quote-link-card")]
          .some(el => el.scrollWidth > el.clientWidth)
      };
    })()`);
    const context = JSON.stringify({ width, metrics });
    assert.deepEqual(metrics.min.slice(0, 4), [120, 84, 86, 140], context);
    assert.ok(Math.abs(metrics.min[4] - Math.min(height * 0.46, 420)) < 0.1, context);
    assert.equal(metrics.columns.length, width === 390 ? 1 : 2, context);
    if (width !== 390) assert.equal(metrics.columns[0], "112px", context);
    assert.equal(metrics.overflow, false, context);
  }
  console.log("Feed layout passed for 18 card combinations and 3 media and quote layouts.");
}
