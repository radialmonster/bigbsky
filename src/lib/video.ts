export const VIDEO_SERVICE = "https://video.bsky.app";
export const VIDEO_MAX_BYTES = 100 * 1000 * 1000;
export const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm", "video/mpeg"];

type JobStatus = { jobId?: string; state?: string; progress?: number; blob?: unknown; error?: string; message?: string };
// The service answers with the status either wrapped or at the top level.
type JobResponse = JobStatus & { jobStatus?: JobStatus };

export function videoFileProblem(file: { type: string; size: number }): string | null {
  if (!VIDEO_TYPES.includes(file.type)) {
    return "Choose an MP4, MOV, WebM or MPEG video.";
  }
  if (file.size > VIDEO_MAX_BYTES) {
    return "Videos must be 100 MB or smaller.";
  }
  return null;
}

async function readStatus(response: Response): Promise<JobStatus> {
  const body = (await response.json().catch(() => ({}))) as JobResponse;
  const status = body.jobStatus ?? body;
  // A repeat upload of the same file is refused but names the finished job.
  if (!response.ok && !status.jobId) {
    throw new Error(status.message || status.error || `Video upload failed (${response.status}).`);
  }
  return status;
}

// Sends the video to Bluesky's processing service and waits for the finished
// blob. `token` is a service-auth token the account's PDS issued for uploadBlob.
export async function uploadVideoBlob(
  file: Blob,
  { did, token, pollMs = 1500, maxPolls = 400 }: { did: string; token: string; pollMs?: number; maxPolls?: number },
): Promise<unknown> {
  const extension = file.type === "video/quicktime" ? "mov" : (file.type.split("/")[1] ?? "mp4");
  const query = new URLSearchParams({ did, name: `${crypto.randomUUID()}.${extension}` });
  let status = await readStatus(
    await fetch(`${VIDEO_SERVICE}/xrpc/app.bsky.video.uploadVideo?${query}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": file.type },
      body: file,
    }),
  );
  for (let poll = 0; poll < maxPolls; poll += 1) {
    if (status.blob) {
      return status.blob;
    }
    if (status.state === "JOB_STATE_FAILED" || !status.jobId) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    status = await readStatus(
      await fetch(`${VIDEO_SERVICE}/xrpc/app.bsky.video.getJobStatus?${new URLSearchParams({ jobId: status.jobId })}`),
    );
  }
  throw new Error(status.message || status.error || "Bluesky could not process this video.");
}
