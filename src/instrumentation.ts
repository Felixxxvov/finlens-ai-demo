export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startLocalPublicationCleanup } = await import("./server/platform/local-publication-store");
    await startLocalPublicationCleanup();
  }
}
