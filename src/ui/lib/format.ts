export const formatTimestamp = (iso: string | null): string => {
  if (iso === null) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;
};

export const formatDuration = (startedAt: string | null, finishedAt: string | null): string => {
  if (startedAt === null) return "not started";
  if (finishedAt === null) return "in progress";
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
};

export const formatEvent = (event: unknown): string => JSON.stringify(event, null, 2) ?? "null";
