export const formatTimestamp = (iso: string | null): string => {
  if (iso === null) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;
};

/** `iso` as wall-clock time in `timeZone`, labelled with the zone: `2030-01-01 03:00:00 Europe/Berlin`. */
export const formatTimestampIn = (iso: string, timeZone: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: string): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")} ${timeZone}`;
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

/** A compact UTC time for dense rows: `Dec 18 23:36:22`. The full one belongs in a `title`. */
export const formatShortTime = (iso: string | null): string => {
  if (iso === null) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const clock = date.toISOString().slice(11, 19);
  return `${MONTHS[date.getUTCMonth()] ?? ""} ${date.getUTCDate()} ${clock}`;
};

/** A run id shortened for tables (`run_01ma5r…6s3f`); the full id belongs in a `title`. */
export const shortId = (id: string): string =>
  id.length <= 16 ? id : `${id.slice(0, 10)}…${id.slice(-4)}`;
