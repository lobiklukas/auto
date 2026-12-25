/**
 * The optional Alchemy stack for `runtime: "sandbox"` (`alchemy deploy
 * gke.alchemy.run.ts`): a GKE Autopilot cluster, whose pods run under GKE
 * Sandbox (gVisor) when they ask for `runtimeClassName: gvisor`, plus
 *
 * - the namespace the worker makes its pods in (`AUTO_SANDBOX_NAMESPACE`),
 * - a NetworkPolicy that lets those pods reach the internet but not the
 *   cluster, the VPC or the metadata server, and nothing reach them,
 * - a Google service account for the worker, allowed to fetch the cluster's
 *   credentials and, through RBAC, only to manage pods and `exec` into them
 *   in that namespace.
 *
 * Settings, read when the stack runs: `GOOGLE_PROJECT_ID` (or the Alchemy GCP
 * profile), `AUTO_GKE_REGION` (default `us-central1`), `AUTO_SANDBOX_NAMESPACE`
 * (default `auto-sandbox`). The runbook is `deploy/gke/README.md`.
 */
import * as GCP from "@alchemy.run/gcp";
import * as Kubernetes from "@alchemy.run/kubernetes";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import { Config, Effect, Layer } from "effect";

/** Private and link-local ranges: the VPC, the cluster's pods and services, and the metadata server. */
const PRIVATE_RANGES = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "169.254.0.0/16",
];

/** What the worker may do in the namespace: make, read, exec into and delete pods. */
const WORKER_RULES = [
  { apiGroups: [""], resources: ["pods"], verbs: ["create", "get", "list", "watch", "delete"] },
  { apiGroups: [""], resources: ["pods/exec"], verbs: ["create", "get"] },
];

export default Alchemy.Stack(
  "AutoSandbox",
  {
    providers: Layer.mergeAll(GCP.providers(), Kubernetes.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const region = yield* Config.String("AUTO_GKE_REGION").pipe(Config.withDefault("us-central1"));
    const namespace = yield* Config.String("AUTO_SANDBOX_NAMESPACE").pipe(
      Config.withDefault("auto-sandbox"),
    );

    // Autopilot: regional, Dataplane V2 (so NetworkPolicy is enforced), and the gvisor RuntimeClass.
    const cluster = yield* GCP.Container.Cluster("Sandbox", {
      location: region,
      autopilot: true,
      releaseChannel: "REGULAR",
      description: "auto: GKE Sandbox pods for runtime sandbox",
    });

    const sandboxNamespace = yield* Kubernetes.Manifest("Namespace", {
      cluster,
      manifest: {
        apiVersion: "v1",
        kind: "Namespace",
        metadata: { name: namespace, labels: { "app.kubernetes.io/managed-by": "auto" } },
      },
    });
    // The namespace's output, so the objects in it are applied after it exists.
    const inNamespace = sandboxNamespace.name;

    yield* Kubernetes.Manifest("SandboxNetworkPolicy", {
      cluster,
      manifest: {
        apiVersion: "networking.k8s.io/v1",
        kind: "NetworkPolicy",
        metadata: { name: "auto-sandbox", namespace: inNamespace },
        spec: {
          podSelector: {},
          policyTypes: ["Ingress", "Egress"],
          // No ingress rule: nothing reaches a sandbox (kubectl exec goes through the kubelet).
          ingress: [],
          egress: [
            { to: [{ ipBlock: { cidr: "0.0.0.0/0", except: PRIVATE_RANGES } }] },
            // DNS: kube-dns, or Cloud DNS through the metadata server's port 53 only.
            {
              to: [
                {
                  namespaceSelector: {
                    matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
                  },
                  podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
                },
                { ipBlock: { cidr: "169.254.169.254/32" } },
              ],
              ports: [
                { protocol: "UDP", port: 53 },
                { protocol: "TCP", port: 53 },
              ],
            },
          ],
        },
      },
    });

    const worker = yield* GCP.IAM.ServiceAccount("Worker", {
      accountId: "auto-sandbox-worker",
      displayName: "auto executor worker (sandbox runtime)",
    });
    // Enough to fetch the cluster's endpoint and credentials; RBAC below decides the rest.
    yield* GCP.IAM.Member("WorkerClusterViewer", {
      kind: "project",
      name: worker.project,
      role: "roles/container.clusterViewer",
      member: Output.interpolate`serviceAccount:${worker.email}`,
    });

    yield* Kubernetes.Manifest("WorkerRole", {
      cluster,
      manifest: {
        apiVersion: "rbac.authorization.k8s.io/v1",
        kind: "Role",
        metadata: { name: "auto-sandbox-worker", namespace: inNamespace },
        rules: WORKER_RULES,
      },
    });
    yield* Kubernetes.Manifest("WorkerRoleBinding", {
      cluster,
      manifest: {
        apiVersion: "rbac.authorization.k8s.io/v1",
        kind: "RoleBinding",
        metadata: { name: "auto-sandbox-worker", namespace: inNamespace },
        roleRef: {
          apiGroup: "rbac.authorization.k8s.io",
          kind: "Role",
          name: "auto-sandbox-worker",
        },
        subjects: [{ apiGroup: "rbac.authorization.k8s.io", kind: "User", name: worker.email }],
      },
    });

    return {
      cluster: cluster.clusterId,
      location: cluster.location,
      project: cluster.project,
      namespace,
      workerServiceAccount: worker.email,
    };
  }),
);
