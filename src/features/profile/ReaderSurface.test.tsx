import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { loadReaderPage } from "./readerPages";
import { ReaderSurface } from "./ReaderSurface";

vi.mock("./readerPages", () => ({ loadReaderPage: vi.fn() }));

function show(activity = true, currentDid: string | undefined = "did:plc:viewer") {
  const reauthorize = vi.fn();
  const view = render(<ReaderSurface
    page={activity ? { kind: "activity" } : { kind: "known-followers", actor: "bsky.app" }}
    currentDid={currentDid} containerRef={{ current: null }} reauthorize={reauthorize}
    localLists={[]} onOpenImage={vi.fn()} onOpenPost={vi.fn()} onOpenProfile={vi.fn()} onToggleListPost={vi.fn()}
  />);
  return { ...view, reauthorize };
}

describe("personal reader pages", () => {
  it.each([true, false])("explains the missing permission without exposing raw scopes (activity=%s)", async (activity) => {
    vi.mocked(loadReaderPage).mockRejectedValueOnce(new Error('Missing required scope "rpc:app.bsky.example"'));
    const view = show(activity);
    fireEvent.click(await view.findByText("Update permissions"));
    expect(view.reauthorize).toHaveBeenCalledOnce();
    expect(view.getByText(activity ? /turned on notifications/ : /also follow/)).toBeTruthy();
    expect(view.queryByText(/rpc:|Retry/)).toBeNull();
  });

  it("retries ordinary errors without requesting permissions", async () => {
    vi.mocked(loadReaderPage).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
      items: [{ did: "did:plc:test", handle: "reader.test" }],
    });
    const view = show();
    fireEvent.click(await view.findByText("Retry"));
    expect(await view.findByText("@reader.test")).toBeTruthy();
    expect(view.queryByText("Update permissions")).toBeNull();
  });

  it("distinguishes an empty activity list from a permissions error", async () => {
    vi.mocked(loadReaderPage).mockResolvedValueOnce({ items: [] });
    const view = show();
    expect(await view.findByText("No activity subscriptions")).toBeTruthy();
    expect(view.queryByText("Update permissions")).toBeNull();
  });

  it("offers sign-in when signed out", async () => {
    vi.mocked(loadReaderPage).mockRejectedValueOnce(new Error("Sign in"));
    const view = show(true, "");
    expect(await view.findByText("Sign in")).toBeTruthy();
    expect(view.queryByText("Update permissions")).toBeNull();
  });
});
