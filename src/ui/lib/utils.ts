import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ReadonlyArray<ClassValue>) {
  return twMerge(clsx(inputs));
}

/**
 * A `forward` hook that puts `base` under the classes the caller chains:
 * `h.span.forward(mergeClass("badge"))`.
 */
export const mergeClass =
  (base: string) =>
  <N extends { readonly elementAttrs: Readonly<Record<string, string>>; class(token: string): N }>(
    node: N,
  ): N =>
    node.class(cn(base, node.elementAttrs["class"]));
