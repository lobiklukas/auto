/**
 * The Website Worker: forwards API and trigger requests to the API Worker via
 * the service binding, and everything else to the built client assets.
 */
import { isApiRequestPath } from "../../routes.ts";

export default {
  fetch(request: Request, env: { API: Fetcher; ASSETS: Fetcher }): Promise<Response> {
    const url = new URL(request.url);
    if (isApiRequestPath(url.pathname)) {
      return env.API.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
