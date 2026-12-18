/** Local port the executor listens on under `alchemy dev` and in tests. */
export const EXECUTOR_PORT = 4123;

/** Where the API Worker reaches the executor during local development. */
export const EXECUTOR_URL = `http://localhost:${EXECUTOR_PORT}`;
