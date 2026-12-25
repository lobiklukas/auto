const TIMESTAMP_PARTS = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
} satisfies Intl.DateTimeFormatOptions;

const partsOf = (format: Intl.DateTimeFormat, date: Date) => {
  const parts = format.formatToParts(date);
  const part = (type: string): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? "";
  return {
    wallClock: `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`,
    zone: part("timeZoneName"),
  };
};

const localTimestamp = new Intl.DateTimeFormat("en-CA", TIMESTAMP_PARTS);

/** `iso` in the reader's timezone, labelled with it: `2030-01-01 03:00:00 GMT+1`. */
export const formatTimestamp = (iso: string | null): string => {
  if (iso === null) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const { wallClock, zone } = partsOf(localTimestamp, date);
  return `${wallClock} ${zone}`;
};

/** `iso` as wall-clock time in `timeZone`, labelled with the zone: `2030-01-01 03:00:00 Europe/Berlin`. */
export const formatTimestampIn = (iso: string, timeZone: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const format = new Intl.DateTimeFormat("en-CA", { ...TIMESTAMP_PARTS, timeZone });
  return `${partsOf(format, date).wallClock} ${timeZone}`;
};

export const formatDuration = (startedAt: string | null, finishedAt: string | null): string => {
  if (startedAt === null) return "not started";
  if (finishedAt === null) return "in progress";
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
};

export const formatJson = (value: unknown): string => JSON.stringify(value, null, 2) ?? "null";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/**
 * A compact time for dense rows, in the reader's timezone: `Dec 18, 23:36:22`.
 * The full one, which names the zone, belongs in a `title`.
 */
export const formatShortTime = (iso: string | null): string => {
  if (iso === null) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${formatShortMinute(iso)}:${twoDigits(date.getSeconds())}`;
};

/** `formatShortTime` without the seconds, for a time still to come: `Dec 19, 03:00`. */
export const formatShortMinute = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const clock = `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
  return `${MONTHS[date.getMonth()] ?? ""} ${date.getDate()}, ${clock}`;
};

/** A time to come as wall-clock time in `timeZone`: `Sat, Dec 26, 03:00`. */
export const formatFire = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));

const relative = new Intl.RelativeTimeFormat("en");

/** How long until `iso`, in its largest whole unit: `in 14 hours`. */
export const formatUntil = (iso: string, now: number): string => {
  const minutes = Math.max(1, Math.round((new Date(iso).getTime() - now) / 60_000));
  if (minutes < 60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  return hours < 24
    ? relative.format(hours, "hour")
    : relative.format(Math.round(hours / 24), "day");
};

/** A run id shortened for tables (`run_01ma5r…6s3f`); the full id belongs in a `title`. */
export const shortId = (id: string): string =>
  id.length <= 16 ? id : `${id.slice(0, 10)}…${id.slice(-4)}`;
