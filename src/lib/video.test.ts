import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadVideoBlob, VIDEO_MAX_BYTES, videoFileProblem } from "./video";

const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 409, json: async () => body }) as Response;
const file = new Blob(["x"], { type: "video/mp4" });

afterEach(() => vi.unstubAllGlobals());

describe("videoFileProblem", () => {
  it("accepts supported videos within the size limit only", () => {
    expect(videoFileProblem({ type: "video/mp4", size: 10 })).toBeNull();
    expect(videoFileProblem({ type: "image/png", size: 10 })).toMatch(/MP4/);
    expect(videoFileProblem({ type: "video/mp4", size: VIDEO_MAX_BYTES + 1 })).toMatch(/100 MB/);
  });
});

describe("uploadVideoBlob", () => {
  it("uploads, then polls until the blob is ready", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply({ jobId: "j", state: "JOB_STATE_CREATED" }))
      .mockResolvedValueOnce(reply({ jobStatus: { jobId: "j", state: "JOB_STATE_COMPLETED", blob: { ref: 1 } } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(uploadVideoBlob(file, { did: "did:plc:a", token: "t", pollMs: 0 })).resolves.toEqual({ ref: 1 });
    expect(fetchMock.mock.calls[0][0]).toContain("uploadVideo?did=did%3Aplc%3Aa");
    expect(fetchMock.mock.calls[1][0]).toContain("getJobStatus?jobId=j");
  });

  it("reuses the finished job when the same video was already uploaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(reply({ jobId: "j", error: "already_exists" }, false))
        .mockResolvedValueOnce(reply({ jobStatus: { jobId: "j", blob: { ref: 2 } } })),
    );
    await expect(uploadVideoBlob(file, { did: "d", token: "t", pollMs: 0 })).resolves.toEqual({ ref: 2 });
  });

  it("reports why processing failed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply({ jobId: "j", state: "JOB_STATE_FAILED", message: "Too long" })));
    await expect(uploadVideoBlob(file, { did: "d", token: "t" })).rejects.toThrow("Too long");
  });
});
