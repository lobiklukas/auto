/**
 * The UI's icons: Lucide's outlines (ISC licence, lucide.dev), copied as path data
 * so they render through `h` like any element. 24×24, 1.75 stroke, `currentColor`.
 * Decorative by default (`aria-hidden`); the control around an icon carries its name.
 */
import type { Html } from "effect/ui/html";

type Shape =
  | { readonly d: string }
  | { readonly circle: readonly [cx: number, cy: number, r: number]; readonly fill?: boolean }
  | { readonly rect: readonly [x: number, y: number, w: number, h: number, rx: number] };

const icons = {
  play: [
    { d: "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" },
  ],
  copy: [
    { rect: [8, 8, 14, 14, 2] },
    { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" },
  ],
  check: [{ d: "M20 6 9 17l-5-5" }],
  pencil: [
    {
      d: "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z",
    },
    { d: "m15 5 4 4" },
  ],
  inbox: [
    { d: "M22 12h-6l-2 3h-4l-2-3H2" },
    {
      d: "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11",
    },
  ],
  trash: [
    { d: "M10 11v6" },
    { d: "M14 11v6" },
    { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" },
    { d: "M3 6h18" },
    { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" },
  ],
  refresh: [
    { d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" },
    { d: "M21 3v5h-5" },
    { d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" },
    { d: "M8 16H3v5" },
  ],
  plus: [{ d: "M5 12h14" }, { d: "M12 5v14" }],
  x: [{ d: "M18 6 6 18" }, { d: "m6 6 12 12" }],
  chevronRight: [{ d: "m9 18 6-6-6-6" }],
  arrowLeft: [{ d: "m12 19-7-7 7-7" }, { d: "M19 12H5" }],
  logOut: [
    { d: "m16 17 5-5-5-5" },
    { d: "M21 12H9" },
    { d: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" },
  ],
  key: [
    {
      d: "M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z",
    },
    { circle: [16.5, 7.5, 0.5], fill: true },
  ],
  webhook: [
    { d: "M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" },
    { d: "m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" },
    { d: "m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" },
  ],
  branch: [{ d: "M15 6a9 9 0 0 0-9 9V3" }, { circle: [18, 6, 3] }, { circle: [6, 18, 3] }],
  folder: [
    {
      d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
    },
  ],
  lock: [{ rect: [3, 11, 18, 11, 2] }, { d: "M7 11V7a5 5 0 0 1 10 0v4" }],
  circleCheck: [{ circle: [12, 12, 10] }, { d: "m16 9-5.5 5.5L8 12" }],
  circleX: [{ circle: [12, 12, 10] }, { d: "m15 9-6 6" }, { d: "m9 9 6 6" }],
  circleSlash: [{ circle: [12, 12, 10] }, { d: "M22 2 2 22" }],
  circleDashed: [
    { d: "M10.1 2.182a10 10 0 0 1 3.8 0" },
    { d: "M13.9 21.818a10 10 0 0 1-3.8 0" },
    { d: "M17.609 3.721a10 10 0 0 1 2.69 2.7" },
    { d: "M2.182 13.9a10 10 0 0 1 0-3.8" },
    { d: "M20.279 17.609a10 10 0 0 1-2.7 2.69" },
    { d: "M21.818 10.1a10 10 0 0 1 0 3.8" },
    { d: "M3.721 6.391a10 10 0 0 1 2.7-2.69" },
    { d: "M6.391 20.279a10 10 0 0 1-2.69-2.7" },
  ],
  circleAlert: [{ circle: [12, 12, 10] }, { d: "M12 8v4" }, { d: "M12 16h.01" }],
  circlePause: [{ circle: [12, 12, 10] }, { d: "M10 15V9" }, { d: "M14 15V9" }],
  loader: [{ d: "M21 12a9 9 0 1 1-6.219-8.56" }],
  terminal: [{ d: "M12 19h8" }, { d: "m4 17 6-6-6-6" }],
  clock: [{ circle: [12, 12, 10] }, { d: "M12 6v6l4 2" }],
  rotate: [{ d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }, { d: "M3 3v5h5" }],
  square: [{ rect: [3, 3, 18, 18, 2] }],
  externalLink: [
    { d: "M15 3h6v6" },
    { d: "M10 14 21 3" },
    { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" },
  ],
  search: [{ d: "m21 21-4.34-4.34" }, { circle: [11, 11, 8] }],
} satisfies Record<string, ReadonlyArray<Shape>>;

export type IconName = keyof typeof icons;

const shape = <M>(h: Html.H<M>, part: Shape) => {
  if ("d" in part) return h.path.attr("d", part.d);
  if ("circle" in part) {
    const [cx, cy, r] = part.circle;
    return h.circle.attrs({
      cx: String(cx),
      cy: String(cy),
      r: String(r),
      fill: part.fill === true ? "currentColor" : "none",
    });
  }
  const [x, y, width, height, rx] = part.rect;
  return h.rect.attrs({
    x: String(x),
    y: String(y),
    width: String(width),
    height: String(height),
    rx: String(rx),
  });
};

/** An outline icon; size it with a `size-*` class (default 16px from the control). */
export const Icon = <M>(h: Html.H<M>, name: IconName) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.75",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
      "data-icon": name,
    })
    .children(icons[name].map((part) => shape(h, part)));
