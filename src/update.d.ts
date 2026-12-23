export function attemptServiceWorkerUpdate(
  update: () => Promise<void>,
  onFailure: (error: unknown) => void
): Promise<boolean>;
