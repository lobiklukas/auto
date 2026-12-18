/** Reading a query's result in a view. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

/** Its typed failure's message, for an alert; null when it has none. */
export const failureMessage = <A, E extends { readonly message: string }>(
  result: AsyncResult.AsyncResult<A, E>,
): string | null =>
  Option.match(AsyncResult.error(result), { onNone: () => null, onSome: (error) => error.message });
