/** Reading a query's result in a view. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

/** The value it holds, also while it refetches or after a failed refetch; else `fallback`. */
export const valueOr = <A, E>(result: AsyncResult.AsyncResult<A, E>, fallback: A): A =>
  AsyncResult.getOrElse(result, () => fallback);

/** Its typed failure's message, for an alert; null when it has none. */
export const failureMessage = <A, E extends { readonly message: string }>(
  result: AsyncResult.AsyncResult<A, E>,
): string | null =>
  Option.match(AsyncResult.error(result), { onNone: () => null, onSome: (error) => error.message });

/** Nothing arrived yet: the first fetch is under way. */
export const isLoading = <A, E>(result: AsyncResult.AsyncResult<A, E>): boolean =>
  AsyncResult.isInitial(result);
