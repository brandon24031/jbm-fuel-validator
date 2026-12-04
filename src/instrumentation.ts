/** Runs once when the server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.CROSSCHECK_WORKER === "off") return;
  const { startCrossCheckWorker } = await import("@/lib/server/crosscheck");
  startCrossCheckWorker();
}
