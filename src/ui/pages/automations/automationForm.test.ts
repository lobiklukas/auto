import { describe, expect, it } from "@effect/vitest";
import { testAutomation } from "../../../domain/testing.ts";
import { automationInputOf, emptyForm, emptyRows, formOf, splitList } from "./automationForm.ts";

const sentryAutomation = testAutomation({
  ref: "develop",
  secrets: [{ secret: "GH_TOKEN", env: "GITHUB_TOKEN" }],
  trigger: {
    kind: "sentry",
    clientSecret: "SENTRY_CLIENT_SECRET",
    authToken: "SENTRY_AUTH_TOKEN",
    baseUrl: "https://de.sentry.io",
    filters: {
      on: ["created", "regression"],
      projects: ["pat-*"],
      environments: ["ci", "ci-v2"],
      tags: { branch: ["main", "next"], service: ["api"] },
      levels: ["error"],
      unhandledOnly: true,
      minEvents: 3,
    },
  },
});

describe("automationForm", () => {
  it("fills the form with an automation and gives back the same automation", () => {
    for (const automation of [testAutomation(), sentryAutomation]) {
      const { form, rows } = formOf(automation);
      const { id: _id, createdAt: _created, updatedAt: _updated, ...fields } = automation;
      expect(automationInputOf(form.values, rows)).toEqual({ value: fields });
    }
  });

  it("leaves blank Sentry lists out, as no filter", () => {
    const form = emptyForm();
    const values = {
      ...form.values,
      name: "n",
      repo: "r",
      trigger: "sentry",
      clientSecret: "C",
      authToken: "T",
      projects: " , ",
    };
    expect(automationInputOf(values, emptyRows())).toMatchObject({
      value: {
        trigger: {
          kind: "sentry",
          clientSecret: "C",
          authToken: "T",
          filters: { on: ["created"] },
        },
      },
    });
  });

  it("finds the first problem in the rows", () => {
    const values = { ...emptyForm().values, name: "n", repo: "r", trigger: "sentry" };
    const rows = emptyRows();
    expect(
      automationInputOf(values, { ...rows, envRows: [{ id: "e", key: "", value: "v" }] }),
    ).toEqual({ error: "Every environment variable needs a key." });
    expect(
      automationInputOf(values, {
        ...rows,
        envRows: [
          { id: "a", key: "A", value: "1" },
          { id: "b", key: "A", value: "2" },
        ],
      }),
    ).toEqual({ error: "Environment variable keys must be unique." });
    expect(
      automationInputOf(values, { ...rows, tagRows: [{ id: "t", key: "branch", values: " " }] }),
    ).toEqual({ error: "The tag filter branch needs at least one value." });
    expect(
      automationInputOf(values, { ...rows, tagRows: [{ id: "t", key: "", values: "main" }] }),
    ).toEqual({ error: "Every tag filter needs a tag name." });
  });

  it("splits lists on commas and newlines", () => {
    expect(splitList("pat-*, simo\nsimo-backend,,")).toEqual(["pat-*", "simo", "simo-backend"]);
  });
});
