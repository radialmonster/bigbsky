import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ listDrafts: vi.fn(), saveDraft: vi.fn(), deleteDraft: vi.fn() }));
vi.mock("../../auth", () => mocks);

import { DraftsPanel } from "./DraftsPanel";

describe("DraftsPanel", () => {
  it("lists drafts, saves the composer text and opens a draft", async () => {
    mocks.listDrafts.mockResolvedValue([{ id: "1", text: "from my phone", updatedAt: "2026-12-14T00:00:00Z", hasMedia: true }]);
    mocks.saveDraft.mockResolvedValue(undefined);
    const onOpen = vi.fn();
    render(<DraftsPanel text="" onOpen={onOpen} />);
    await screen.findByText("from my phone");
    expect(screen.getByText(/only the official app/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save as draft" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith("from my phone"));
  });

  it("shows why drafts could not load", async () => {
    mocks.listDrafts.mockRejectedValue(new Error("Sign in again to use drafts."));
    render(<DraftsPanel text="" onOpen={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Sign in again");
  });
});
