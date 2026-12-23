export async function attemptServiceWorkerUpdate(
  update: () => Promise<void>,
  onFailure: (error: unknown) => void
): Promise<boolean> {
  try {
    await update();
    return true;
  } catch (error) {
    onFailure(error);
    return false;
  }
}
