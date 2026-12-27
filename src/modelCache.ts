// Talk to the model worker directly, even when runner.js has been evicted.
export function workerReply(controller: ServiceWorker, repair = false) {
  return new Promise<{version: string; missing: number; total: number}>((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(Error("Runtime check timed out"));
    }, 45000);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    try {
      controller.postMessage({type: "MODEL_CACHE_STATUS", repair}, [channel.port2]);
    } catch (error) {
      clearTimeout(timer);
      channel.port1.close();
      reject(error);
    }
  });
}
