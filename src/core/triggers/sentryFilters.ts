/**
 * A `sentry` trigger's filters over an issue and one of its events, and the
 * event a run gets. A filter that is set must match; a list matches when one
 * of its entries does, so an empty list matches nothing.
 */
import type { SentryEvent, SentryFilters, SentryIssueEvent } from "../../domain/Trigger.ts";
import type { SentryEventFacts, SentryIssue } from "./sentryEvent.ts";

const ISSUE_ACTION: Record<SentryIssueEvent, string> = {
  created: "issue created",
  regression: "issue unresolved",
};

const listed = (values: ReadonlyArray<string>): string =>
  values.length === 0 ? "(none)" : values.join(", ");

/** `*` matches any run of characters, `?` any one; everything else is literal. */
export const globMatches = (glob: string, value: string): boolean => {
  const pattern = glob
    .split("")
    .map((char) =>
      char === "*" ? ".*" : char === "?" ? "." : char.replace(/[.+^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");
  return new RegExp(`^${pattern}$`).test(value);
};

/** Why `on` turns down an issue webhook, or null when it lets it through. */
export const onFilterReason = (filters: SentryFilters, on: SentryIssueEvent): string | null =>
  filters.on.includes(on)
    ? null
    : `on: ${ISSUE_ACTION[on]} (${on}) is not one of ${listed(filters.on)}`;

const tagsReason = (
  tags: Readonly<Record<string, ReadonlyArray<string>>>,
  event: SentryEventFacts,
): string | null => {
  for (const [key, allowed] of Object.entries(tags)) {
    const value = event.tags[key];
    if (value === undefined) return `tags: the event has no ${key} tag`;
    if (!allowed.includes(value)) return `tags: ${key} is ${value}, not one of ${listed(allowed)}`;
  }
  return null;
};

/**
 * The reason of the first filter that turns the issue down, naming that
 * filter, or null when every filter lets it through. `on` is checked before
 * (`onFilterReason`), as it needs no API call.
 */
export const sentryFilterReason = (
  filters: SentryFilters,
  issue: SentryIssue,
  event: SentryEventFacts,
): string | null => {
  const { projects, environments, levels, tags, unhandledOnly, minEvents } = filters;
  if (projects !== undefined && !projects.some((glob) => globMatches(glob, issue.project))) {
    return `projects: ${issue.project} does not match ${listed(projects)}`;
  }
  if (environments !== undefined) {
    if (event.environment === null) return "environments: the event has no environment";
    if (!environments.includes(event.environment)) {
      return `environments: ${event.environment} is not one of ${listed(environments)}`;
    }
  }
  const level = event.level ?? issue.level;
  if (levels !== undefined && !levels.some((allowed) => allowed === level)) {
    return `levels: ${level} is not one of ${listed(levels)}`;
  }
  if (unhandledOnly === true && !event.unhandled) {
    return "unhandledOnly: the event was handled";
  }
  if (minEvents !== undefined && issue.count < minEvents) {
    return `minEvents: the issue has ${issue.count} event(s), fewer than ${minEvents}`;
  }
  return tags === undefined ? null : tagsReason(tags, event);
};

/** The run's event: the issue, with the event's environment, release, tags and level. */
export const sentryEvent = (issue: SentryIssue, event: SentryEventFacts): SentryEvent => ({
  source: "sentry",
  issueId: issue.id,
  shortId: issue.shortId,
  project: issue.project,
  url: issue.permalink,
  environment: event.environment,
  release: event.release,
  tags: event.tags,
  title: issue.title,
  culprit: issue.culprit,
  level: event.level ?? issue.level,
});
