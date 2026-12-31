// An idle deadline alone never fires in a continuous stream of requests.
// Finish the current request before releasing its parser. ZIP continuations
// carry their progress on the page and can resume in a fresh worker.
export const MAX_PARSER_REQUESTS = 128;
