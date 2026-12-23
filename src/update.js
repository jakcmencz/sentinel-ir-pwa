export async function attemptServiceWorkerUpdate(update, onFailure) {
  try {
    await update();
    return true;
  } catch (error) {
    onFailure(error);
    return false;
  }
}
