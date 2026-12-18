import { describe, expect, it } from "@effect/vitest";
import type { SentryFilters } from "../../domain/Trigger.ts";
import type { SentryEventFacts, SentryIssue } from "./sentryEvent.ts";
import { globMatches, onFilterReason, sentryEvent, sentryFilterReason } from "./sentryFilters.ts";

const issue: SentryIssue = {
  id: "7904415565",
  shortId: "PAT-CM-C",
  title: "Error: database error",
  culprit: "GET /recordings/:id",
  permalink: "https://example.sentry.io/issues/7904415565/",
  level: "error",
  project: "pat-cm",
  count: 3,
};

const event: SentryEventFacts = {
  environment: "ci-v2",
  release: "ed5e9f4",
  level: "error",
  tags: { branch: "MOB-00000-new-pat", service: "context-manager" },
  unhandled: true,
};

const reason = (
  filters: Partial<SentryFilters>,
  overrides: { issue?: Partial<SentryIssue>; event?: Partial<SentryEventFacts> } = {},
) =>
  sentryFilterReason(
    { on: ["created"], ...filters },
    { ...issue, ...overrides.issue },
    { ...event, ...overrides.event },
  );

describe("globMatches", () => {
  it("matches * and ? and takes every other character literally", () => {
    expect(globMatches("pat-*", "pat-cm")).toBe(true);
    expect(globMatches("pat-*", "simo")).toBe(false);
    expect(globMatches("pat-?m", "pat-cm")).toBe(true);
    expect(globMatches("pat.cm", "pat-cm")).toBe(false);
    expect(globMatches("simo", "simo-backend")).toBe(false);
    expect(globMatches("*", "")).toBe(true);
  });
});

describe("sentryFilterReason", () => {
  it("lets an issue through when no filter is set, or every set filter matches", () => {
    expect(reason({})).toBeNull();
    expect(
      reason({
        projects: ["simo", "pat-*"],
        environments: ["ci", "ci-v2"],
        tags: { branch: ["main", "MOB-00000-new-pat"], service: ["context-manager"] },
        levels: ["error", "fatal"],
        unhandledOnly: true,
        minEvents: 3,
      }),
    ).toBeNull();
  });

  it("names the filter that turned the issue down", () => {
    expect(reason({ projects: ["simo*"] })).toBe("projects: pat-cm does not match simo*");
    expect(reason({ projects: [] })).toBe("projects: pat-cm does not match (none)");
    expect(reason({ environments: ["ci"] })).toBe("environments: ci-v2 is not one of ci");
    expect(reason({ environments: ["ci"] }, { event: { environment: null } })).toBe(
      "environments: the event has no environment",
    );
    expect(reason({ levels: ["fatal"] })).toBe("levels: error is not one of fatal");
    expect(reason({ unhandledOnly: true }, { event: { unhandled: false } })).toBe(
      "unhandledOnly: the event was handled",
    );
    expect(reason({ unhandledOnly: false }, { event: { unhandled: false } })).toBeNull();
    expect(reason({ minEvents: 5 })).toBe("minEvents: the issue has 3 event(s), fewer than 5");
  });

  it("needs every tag key, with any of its values", () => {
    expect(reason({ tags: { branch: ["main"] } })).toBe(
      "tags: branch is MOB-00000-new-pat, not one of main",
    );
    expect(reason({ tags: { branch: ["MOB-00000-new-pat"], region: ["eu"] } })).toBe(
      "tags: the event has no region tag",
    );
  });

  it("falls back to the issue's level when the event has none", () => {
    expect(reason({ levels: ["warning"] }, { event: { level: null } })).toBe(
      "levels: error is not one of warning",
    );
  });
});

describe("onFilterReason", () => {
  it("lets created and regressed issues through as on says", () => {
    expect(onFilterReason({ on: ["created"] }, "created")).toBeNull();
    expect(onFilterReason({ on: ["created"] }, "regression")).toBe(
      "on: issue unresolved (regression) is not one of created",
    );
    expect(onFilterReason({ on: [] }, "created")).toBe(
      "on: issue created (created) is not one of (none)",
    );
  });
});

describe("sentryEvent", () => {
  it("normalizes the issue and its event into the run's event", () => {
    expect(sentryEvent(issue, event)).toEqual({
      source: "sentry",
      issueId: "7904415565",
      shortId: "PAT-CM-C",
      project: "pat-cm",
      url: "https://example.sentry.io/issues/7904415565/",
      environment: "ci-v2",
      release: "ed5e9f4",
      tags: { branch: "MOB-00000-new-pat", service: "context-manager" },
      title: "Error: database error",
      culprit: "GET /recordings/:id",
      level: "error",
    });
    expect(sentryEvent(issue, { ...event, level: null }).level).toBe("error");
  });
});
