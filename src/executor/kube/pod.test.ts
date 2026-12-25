import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, FileSystem, Result } from "effect";
import { RunId } from "../../domain/Ids.ts";
import { sh } from "../testing.ts";
import {
  cpuQuantity,
  envScript,
  memoryQuantity,
  type PodObject,
  podManifest,
  podName,
  podPhase,
  workerLabelValue,
} from "./pod.ts";

const RUN = RunId.make("run_0000000000000000000000000a");

const manifestOf = (overrides: Partial<Parameters<typeof podManifest>[0]> = {}) =>
  podManifest({
    name: podName(RUN, 2),
    namespace: "auto-sandbox",
    runId: RUN,
    workerId: "worker-1",
    image: "oven/bun:1.4.5",
    runtimeClass: "gvisor",
    resources: undefined,
    defaults: { cpu: "1", memory: "2Gi", disk: "10Gi" },
    mounts: ["/state/checkouts/run_a", "/state/run_a"],
    activeDeadline: Duration.minutes(41),
    ...overrides,
  });

describe("pod names and labels", () => {
  it("names the pod after the run and attempt, as a valid object name", () => {
    expect(podName(RUN, 2)).toBe("auto-run-0000000000000000000000000a-2");
  });

  it("makes any worker id a valid label value", () => {
    expect(workerLabelValue("host.local-1234")).toBe("host.local-1234");
    expect(workerLabelValue("my host/1")).toBe("my-host-1");
    expect(workerLabelValue(`-${"w".repeat(80)}`)).toBe("w".repeat(62));
    expect(workerLabelValue("@@@")).toBe("worker");
  });
});

describe("podManifest", () => {
  it("is a GKE Sandbox pod with no token, requests equal to limits, and the dirs at their host paths", () => {
    const manifest = manifestOf();
    expect(manifest.metadata).toEqual({
      name: "auto-run-0000000000000000000000000a-2",
      namespace: "auto-sandbox",
      labels: {
        "auto.run": RUN,
        "auto.worker": "worker-1",
        "app.kubernetes.io/managed-by": "auto",
      },
    });
    expect(manifest.spec).toMatchObject({
      runtimeClassName: "gvisor",
      restartPolicy: "Never",
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      activeDeadlineSeconds: 2460,
    });
    const [container] = manifest.spec.containers;
    expect(container?.command).toEqual(["tail", "-f", "/dev/null"]);
    const limits = { cpu: "1", memory: "2Gi", "ephemeral-storage": "10Gi" };
    expect(container?.resources).toEqual({ requests: limits, limits });
    expect(container?.volumeMounts).toEqual([
      { name: "dir-0", mountPath: "/state/run_a" },
      { name: "dir-1", mountPath: "/state/checkouts/run_a" },
      { name: "env", mountPath: "/run/auto" },
    ]);
    expect(manifest.spec.volumes.at(-1)).toEqual({
      name: "env",
      emptyDir: { medium: "Memory", sizeLimit: "1Mi" },
    });
  });

  it("takes the config's resources in Kubernetes units, and leaves the runtime class out when off", () => {
    const manifest = manifestOf({ resources: { cpus: 1.5, memory: "4g" }, runtimeClass: null });
    expect(manifest.spec).not.toHaveProperty("runtimeClassName");
    expect(manifest.spec.containers[0]?.resources.limits).toEqual({
      cpu: "1500m",
      memory: "4Gi",
      "ephemeral-storage": "10Gi",
    });
  });

  it("converts Docker sizes and cpus", () => {
    expect([memoryQuantity("12g"), memoryQuantity("512M"), memoryQuantity("64k")]).toEqual([
      "12Gi",
      "512Mi",
      "64Ki",
    ]);
    expect(memoryQuantity("1048576")).toBe("1048576");
    expect([cpuQuantity(2), cpuQuantity(0.25), cpuQuantity(0.0001)]).toEqual([
      "2000m",
      "250m",
      "1m",
    ]);
  });
});

describe("envScript", () => {
  it.live("exports every value exactly as sh reads it back, line breaks and quotes included", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-env-script-" });
      const values = {
        PLAIN: "hola",
        QUOTES: `it's "quoted" $HOME \`date\``,
        LINES: "line-one\nline-two\n",
        EMPTY: "",
      };
      const script = envScript(values);
      if (Result.isFailure(script)) return expect.unreachable(script.failure);
      yield* fs.writeFileString(`${dir}/env`, script.success);
      for (const [key, value] of Object.entries(values)) {
        // `sh` strips one trailing newline from the output; the marker keeps it.
        const read = yield* sh(dir, `. ./env && printf '%s|' "$${key}"`);
        expect(read).toBe(`${value}|`.trim());
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("refuses a key the shell cannot name", () => {
    const script = envScript({ "BAD-KEY": "x" });
    expect(Result.isFailure(script) && script.failure).toBe(
      'env "BAD-KEY" is not a name the sandbox\'s shell can export',
    );
  });
});

describe("podPhase", () => {
  const pod = (status: NonNullable<PodObject["status"]>): PodObject => ({ status });

  it("is running once the container runs", () => {
    expect(
      podPhase(
        pod({
          phase: "Running",
          containerStatuses: [{ name: "sandbox", ready: true, state: { running: {} } }],
        }),
      ),
    ).toEqual({ _tag: "running" });
  });

  it("waits through scheduling and pulling, saying why", () => {
    expect(
      podPhase(
        pod({
          phase: "Pending",
          conditions: [
            {
              type: "PodScheduled",
              status: "False",
              reason: "Unschedulable",
              message: "pod triggered scale-up",
            },
          ],
        }),
      ),
    ).toEqual({ _tag: "pending", message: "Unschedulable: pod triggered scale-up" });
    expect(
      podPhase(
        pod({
          phase: "Pending",
          containerStatuses: [
            { name: "sandbox", state: { waiting: { reason: "ContainerCreating" } } },
          ],
        }),
      ),
    ).toEqual({ _tag: "pending", message: "ContainerCreating" });
  });

  it("fails for good on an image that cannot be pulled or a container that stopped", () => {
    expect(
      podPhase(
        pod({
          phase: "Pending",
          containerStatuses: [
            {
              name: "sandbox",
              state: { waiting: { reason: "ErrImagePull", message: "not found" } },
            },
          ],
        }),
      ),
    ).toEqual({ _tag: "failed", message: "ErrImagePull: not found" });
    expect(
      podPhase(
        pod({
          phase: "Running",
          containerStatuses: [
            { name: "sandbox", state: { terminated: { reason: "Error", exitCode: 127 } } },
          ],
        }),
      ),
    ).toEqual({ _tag: "failed", message: "Error" });
    expect(podPhase(pod({ phase: "Failed", reason: "DeadlineExceeded" }))).toEqual({
      _tag: "failed",
      message: "DeadlineExceeded",
    });
  });
});
