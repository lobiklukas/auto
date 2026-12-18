import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { AutomationInput, AutomationPatch } from "./Automation.ts";

const decodeInput = Schema.decodeUnknownResult(AutomationInput);

/** The message of the one failed check, or the decoded value. */
const decode = (input: unknown) => {
  const result = decodeInput(input);
  return result._tag === "Success" ? result.success : result.failure.message.split("\n")[0];
};

const base = { name: "hello", repo: "examples/hello-auto" };
const sentryTrigger = {
  kind: "sentry",
  clientSecret: "SENTRY_CLIENT_SECRET",
  authToken: "SENTRY_AUTH_TOKEN",
  filters: {},
};

describe("AutomationInput", () => {
  it("trims the text fields before checking them", () => {
    expect(
      decode({
        name: " hello ",
        repo: " examples/hello-auto ",
        ref: " main ",
        autoDir: " .auto ",
        env: [{ key: " GREETING ", value: " hola " }],
        secrets: [{ secret: "GH_TOKEN", env: " GITHUB_TOKEN " }],
      }),
    ).toEqual({
      name: "hello",
      repo: "examples/hello-auto",
      ref: "main",
      autoDir: ".auto",
      env: [{ key: "GREETING", value: " hola " }],
      secrets: [{ secret: "GH_TOKEN", env: "GITHUB_TOKEN" }],
    });
  });

  it("rejects bad names, folders, env names and limits with their rule", () => {
    const cases: ReadonlyArray<readonly [unknown, string]> = [
      [{ ...base, name: "  " }, "name is required"],
      [{ ...base, name: "x".repeat(121) }, "name must be at most 120 characters"],
      [{ ...base, repo: "" }, "repo is required"],
      [{ ...base, autoDir: "../x" }, "autoDir must be a relative folder inside the repository"],
      [{ ...base, autoDir: "/abs" }, "autoDir must be a relative folder inside the repository"],
      [{ ...base, autoDir: " " }, "autoDir must be a relative folder inside the repository"],
      [
        { ...base, env: [{ key: "1BAD", value: "" }] },
        "an env variable name is letters, digits and underscores, not starting with a digit",
      ],
      [
        { ...base, secrets: [{ secret: "GH_TOKEN", env: "" }] },
        "an env variable name is letters, digits and underscores, not starting with a digit",
      ],
      [{ ...base, concurrency: 0 }, "concurrency must be an integer from 1 to 32"],
      [{ ...base, concurrency: 1.5 }, "Expected an integer"],
      [{ ...base, maxAttempts: 11 }, "maxAttempts must be an integer from 1 to 10"],
      ...["de.sentry.io", "ftp://sentry.example", "https://"].map(
        (baseUrl) =>
          [
            { ...base, trigger: { ...sentryTrigger, baseUrl } },
            "baseUrl must be an http(s) URL, e.g. https://sentry.io",
          ] as const,
      ),
    ];
    for (const [input, message] of cases) expect(decode(input)).toBe(message);
  });

  it("takes a Sentry base URL over https, or http for a self-hosted Sentry", () => {
    for (const baseUrl of ["https://de.sentry.io", "http://sentry.internal:9000/"]) {
      expect(decode({ ...base, trigger: { ...sentryTrigger, baseUrl } })).toMatchObject({
        trigger: { baseUrl },
      });
    }
  });

  it("applies the same rules to the fields a patch sets", () => {
    expect(Schema.decodeUnknownSync(AutomationPatch)({ concurrency: 4 })).toEqual({
      concurrency: 4,
    });
    expect(Schema.decodeUnknownResult(AutomationPatch)({ name: "" })._tag).toBe("Failure");
  });
});
