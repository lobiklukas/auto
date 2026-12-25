# Sandbox runs on GKE

`runtime: "sandbox"` runs each attempt in one pod on a GKE cluster under
[GKE Sandbox](https://cloud.google.com/kubernetes-engine/docs/concepts/sandbox-pods): the pod asks for
`runtimeClassName: gvisor`, so the workflow's system calls go to gVisor's user-space kernel instead of the
node's. The executor worker stays where it is (the VM, or any host). It drives the cluster with `kubectl`.

`gke.alchemy.run.ts` (`src/platform/gke/stack.ts`) is a separate Alchemy stack from the Cloudflare one. It
declares:

| Resource                     | What                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| `GCP.Container.Cluster`      | A regional Autopilot cluster (`REGULAR` channel). Autopilot has gVisor on by default.  |
| Namespace                    | `auto-sandbox` (`AUTO_SANDBOX_NAMESPACE`): where the worker makes its pods             |
| NetworkPolicy `auto-sandbox` | No ingress; egress to the internet and DNS only, not to private ranges or `169.254/16` |
| `GCP.IAM.ServiceAccount`     | `auto-sandbox-worker`, with `roles/container.clusterViewer` on the project             |
| Role and RoleBinding         | That account may create, read, delete and `exec` into pods, in the namespace only      |

## Deploy

Never deploy or destroy without the owner's approval. Needs the `container` and `iam` APIs enabled.

```sh
gcloud auth application-default login
export GOOGLE_PROJECT_ID=my-project AUTO_GKE_REGION=europe-west1   # region default: us-central1
bunx alchemy deploy gke.alchemy.run.ts --stage prod
```

The outputs name the cluster, its location and project, the namespace, and the worker's service account.

## Connect a worker

The worker needs `kubectl` and `gke-gcloud-auth-plugin` on its `PATH`, and credentials of the
`auto-sandbox-worker` service account (a key in `GOOGLE_APPLICATION_CREDENTIALS`, or the account attached
to the VM). Then write a kubeconfig the worker reads:

```sh
export KUBECONFIG=/srv/auto/kube/config
gcloud container clusters get-credentials <cluster> --region <location> --project <project>
```

and set on the worker:

```sh
AUTO_SANDBOX_NAMESPACE=auto-sandbox
AUTO_SANDBOX_KUBE_CONTEXT=gke_<project>_<location>_<cluster>
KUBECONFIG=/srv/auto/kube/config
# optional: AUTO_SANDBOX_START_TIMEOUT=10 minutes, AUTO_SANDBOX_CPU=1, AUTO_SANDBOX_MEMORY=2Gi, AUTO_SANDBOX_DISK=10Gi
```

Without `AUTO_SANDBOX_NAMESPACE` the worker refuses `sandbox`. `auto validate` shows that as a warning.

The root `Dockerfile` does not include `kubectl` or `gke-gcloud-auth-plugin`. To run sandbox runs from
the VM's compose `worker`, build an image that adds both, and mount the kubeconfig and the key.

## What the sandbox does and does not isolate

- The workflow runs in gVisor, as the image's user, with no service-account token, no host path, no
  Docker socket and no privileged mode. GKE Sandbox does not allow those.
- Its network reaches the internet but not the VPC, other pods or the metadata server, and nothing can
  reach it. The worker reaches it through `kubectl exec`, which goes through the API server and kubelet.
- The worker's credentials are not in the pod. They are on the worker host, so a `process` run on the
  same worker can read the kubeconfig and the key and manage sandbox pods. Give sandbox runs a worker of
  their own if `process` runs there are untrusted.
- `auto.config.ts` is still loaded on the worker host by `bun`, for every runtime, so its top-level code
  is not sandboxed. Keep the config declarative.
- Pods are deleted when their attempt ends. Each has an `activeDeadlineSeconds` (timeout + start timeout
  - 30 minutes), so a pod a crashed worker left stops on its own. A worker's janitor deletes the pods of
    runs it no longer holds, at start and hourly.

## Local check with kind

kind has no gVisor, so set `AUTO_SANDBOX_RUNTIME_CLASS=none`. That pod is not isolated: use it only to
test the runtime. A kubeconfig of its own keeps your current kubectl context, and every other cluster,
out of reach:

```sh
export KUBECONFIG=/tmp/auto-kind.kubeconfig
kind create cluster --name auto-sandbox --kubeconfig "$KUBECONFIG"
kubectl --context kind-auto-sandbox create namespace auto-sandbox
echo '{"name":"auto"}' | AUTO_SANDBOX_NAMESPACE=auto-sandbox AUTO_SANDBOX_KUBE_CONTEXT=kind-auto-sandbox \
  AUTO_SANDBOX_RUNTIME_CLASS=none bun run cli run examples/hello-auto --auto-dir .auto-sandbox --event -
AUTO_TEST_SANDBOX_CONTEXT=kind-auto-sandbox bunx vitest run test/sandbox.test.ts   # the live tests
kind delete cluster --name auto-sandbox --kubeconfig "$KUBECONFIG"
```
