import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FeedPost } from "../../api";
import { MeasuredPostRow } from "./VirtualPostList";

const post = { uri: "at://post/1" } as FeedPost;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function measuredWith(height: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ height } as DOMRect);
  const onMeasured = vi.fn();
  render(
    <MeasuredPostRow post={post} rowKey="row" onMeasured={onMeasured}>
      <p>text</p>
    </MeasuredPostRow>,
  );
  return onMeasured;
}

describe("MeasuredPostRow", () => {
  it("reports the height of a rendered row", () => {
    expect(measuredWith(120.4)).toHaveBeenCalledWith("row", 121);
  });

  it("ignores a 0px reading, as a removed row gives", () => {
    expect(measuredWith(0)).not.toHaveBeenCalled();
  });
});
