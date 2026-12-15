# AWS EC2 Deployment Runbook — RMBL Sensor Suite Public Demo

This runbook provisions a new **`rmbl-sensor-suite-apps` EC2 instance** inside the
existing AWS account that contains Sensor Suite IoT Core, S3, and ingestion
infrastructure, and prepares it to host the verified two-service public dashboard
Docker Compose stack. The instance is intended to become a shared multi-service
application host: initially it runs only the dashboard `app` and `proxy` containers;
future workloads may include Telegraf, InfluxDB, WireGuard, and a private station
maintenance application. That future architecture is **not** implemented here. This
is a deployment-preparation document only: it does not provision AWS resources,
modify existing IoT Core/S3/ingestion or other existing cloud resources, change
DNS/IAM/S3 policies, routing, security groups, or networking, restart shared
services, or authorize a deployment. Stop before any action that would alter
existing AWS infrastructure.

**Recommended architecture:** **Path A — CloudFront VPC origin to the new
`rmbl-sensor-suite-apps` instance, with CloudFront providing the default HTTPS
hostname (`https://<distribution-id>.cloudfront.net`).** Launch the new instance in
an owner-approved existing VPC and subnet in the existing AWS account; do not create
a new VPC or subnet, modify existing resources, or change existing IoT Core, S3,
ingestion, route tables, or security groups. The public dashboard runs as its own
Compose project and isolated Compose network with the repository's explicit
resource limits and a verified free host origin port. **Do not assume TCP port 80
is available**: although the new host starts empty, verify listeners before
deployment; the checked-in `compose.prod.yaml` maps port 80, so any occupied or
reserved port requires an approved operator-local Compose override to a free
`<ORIGIN_PORT>` (section B.4). Path B is a documented fallback only and requires an
authorization-gated Nginx change that is not present in this repository.

The new host is being provisioned with future shared-host use in mind. Once
Telegraf, InfluxDB, WireGuard, a private station maintenance application, reverse
proxies, or other Sensor Suite services are added, they will share this instance
with the dashboard. The deployment must preserve existing AWS-account resources
(IoT Core, S3, and ingestion) and future co-hosted services, inspect available
CPU/RAM/disk and port bindings first, avoid Compose project/network name collisions,
isolate each service's project and network, and retain the dashboard's container
resource limits. Initial proposed host configuration is region `us-west-2` (subject
to confirmation), Ubuntu Server 24.04 LTS x86_64, `t3.medium`, 30 GiB gp3 root
volume, and Docker Engine plus Docker Compose. No purchased domain, Route 53 zone,
ALB, ECS, Kubernetes, Redis, RDS, AWS WAF, viewer authentication, or new NAT gateway
is required. Evaluate resizing only if measured headroom is insufficient, with
owner approval and a maintenance window; resizing is not an assumed step.

## 0. Deployment Checklist

Use this checklist during actual deployment. Do not fill placeholders with
guessed account-specific values.

### Operator-supplied values (collect before deployment)

| Item | Value to supply | Notes / source |
| --- | --- | --- |
| AWS account and region | Existing AWS account containing Sensor Suite IoT Core, S3, and ingestion infrastructure; region `us-west-2` (Oregon), subject to confirmation | Verify existing IoT Core, S3 bucket, and ingestion; do not modify existing resources. |
| New EC2 instance | Name `rmbl-sensor-suite-apps`; Ubuntu Server 24.04 LTS x86_64; `t3.medium` (proposed initial type); 30 GiB gp3 root volume; `<APP_EC2_INSTANCE_ID>`, `<APP_PRIVATE_IP>`, `<APP_PRIVATE_DNS>`, public IP/DNS if assigned, recorded after launch | **Provision per section C.3 only after approval.** Intended future shared application host; initially dashboard and Nginx containers only. |
| Host OS, architecture, and runtime | Ubuntu Server 24.04 LTS x86_64; Docker Engine and Docker Compose installed during provisioning; `<HOST_ADMIN_CONTACT>` | Do not reimage or alter existing account resources. Verify Docker Compose >= 2.24.4. |
| Host capacity and headroom | `t3.medium` (2 vCPU, 4 GiB baseline), 30 GiB gp3 usage, CPU credit mode/balance, new-host baseline | Inspect after launch; retain limits; capacity planning must allow future Telegraf/InfluxDB/WireGuard/maintenance workloads. Resizing only if measured insufficient (C.5). |
| Future co-hosted services | Future Telegraf, InfluxDB, WireGuard, private station maintenance app, reverse proxies (not deployed by this runbook) | Preserve future workloads and account resources; each future service uses its own Compose project/network. Do not edit existing ingestion config, systemd units, routes, firewall, or WireGuard config. |
| Existing VPC, subnet, and IGW | `<VPC_ID>`, `<SUBNET_ID>`, `<AZ>`, `<IGW_ID>`; free IPv4 addresses for the new EC2 instance and the CloudFront VPC origin ENI | Launch the new instance into an approved **existing** VPC/subnet; do not create/modify VPCs, subnets, IGWs, routes, or existing resources. |
| Approved subnet egress | Existing public subnet (auto-assign public IPv4 only if approved) or existing private subnet with existing NAT/endpoints/proxy; `<ROUTE_TABLE_ID>` | VPC origin requires an attached IGW. Do not change route tables, create a NAT, or assume private-subnet egress. |
| Origin host port and bind address | `<ORIGIN_PORT>` verified free on `<ORIGIN_BIND_ADDRESS>` | Checked-in `compose.prod.yaml` maps host port 80 to container 8080. **Do not assume port 80 is available**; if occupied or reserved use the operator-local override in B.4; never stop another listener. |
| Compose project and network namespace | `<COMPOSE_PROJECT_NAME>` verified unique; checked-in default `sensor-suite-live-data-demo` | New host starts without dashboard containers; later verify no collision with other/future Compose projects, networks, or image tags; use explicit `-p` consistently. |
| Existing S3 endpoint / network path | `<S3_GATEWAY_ENDPOINT_ID>` or `<EGRESS_PATH>` | Reuse the existing approved path for the new host; do not change route tables, endpoints, bucket policy, or ingestion IAM; see B and G. |
| EC2 administration | Preferred: SSM Session Manager using a new dedicated instance profile; alternative owner-approved VPN/bastion/SSH path with `<ADMIN_SOURCE_CIDR_OR_SG_ID>` | No public SSH (`0.0.0.0/0` or `::/0` on port 22). Do not reuse or broaden existing ingestion/IoT IAM roles. |
| IAM permissions for provisioning | Launch/tag/terminate **only the new app instance**; create its EBS/SG/instance profile/SSM permissions; create CloudFront distribution/VPC origin; service-linked roles | No permission to modify existing IoT Core, S3, ingestion, VPC, or existing IAM resources. Do not place AWS keys on the host or in the repo. |
| Security groups | New dedicated `rmbl-sensor-suite-apps-sg` at launch; new dedicated `<ORIGIN_SG_ID>` (`rmbl-demo-origin-sg`) attached to the new instance; later CloudFront `CloudFront-VPCOrigins-Service-SG` ID (Path A) | **Rules are additive.** Both SGs are new; do not edit existing account SGs; confirm no attached SG allows the selected origin port broadly. |
| Local port override | Optional `/etc/rmbl-demo/compose.shared-host.yaml` if port 80 is unavailable | Operator-supplied, outside repo, gitignored by location; replaces only `ports` with `!override`; see B.4. |
| Tags and ownership | New app-host/demo resources tagged `Name=rmbl-sensor-suite-apps` (instance) and `<OWNER>`, `<COST_CENTER>`, `<EXPIRES_ON>` | Do not overwrite existing account resource tags. Retain the new host for future services by default; terminate it only with explicit owner approval. |
| Approved Git commit | `<APPROVED_COMMIT_SHA>` and repository access method | Never embed tokens or keys in URLs, scripts, or shell history. |
| Operator proxy trust file | `nginx/realip.prod.conf` with verified CIDRs/addresses | Created on host, gitignored; never use `0.0.0.0/0` or `::/0`. Prefer exact VPC origin ENI addresses on a shared subnet. |
| CloudFront hostname | `<DISTRIBUTION_ID>.cloudfront.net` (assigned after creation) | No alternate domain name or custom certificate needed. |
| Budget and teardown owner | `<BUDGET_OWNER>` and alert thresholds | Scope to incremental demo resources; use AWS Budgets/Cost Explorer and official pricing pages. |
| Path B only (if selected) | `<ORIGIN_SECRET>` and approved Nginx origin-verification change | Path B is not deployable with the current Nginx config; see section B. |

### Values already established by the repository

| Item | Established value |
| --- | --- |
| Deployment target | New `rmbl-sensor-suite-apps` EC2 instance provisioned in an approved existing VPC/subnet of the existing AWS account; dashboard `app` and `proxy` initially, future Telegraf/InfluxDB/WireGuard/maintenance containers later |
| Services | `app` (non-root Gunicorn/Flask) and `proxy` (unprivileged Nginx), built from `Dockerfile` and `nginx/Dockerfile` |
| Application routing | Public: `/`, `/index.html`, `/app.js`, `/styles.css`, `/image.png`, `/api/telemetry`; everything else blocked, including `/api/windrose`, `/api/health`, source, docs, and unknown routes |
| Methods | `GET` and `HEAD` only; non-GET/HEAD returns `405` at Nginx |
| App listener | Internal Compose network `app:8000`; port `8000` is never published to the host |
| Production origin listener | Checked-in `compose.prod.yaml` maps host port `80` to container port `8080` via `!override`, intentionally plain HTTP behind CloudFront. On the new host, verify port 80 is free; otherwise use the approved operator-local override to a verified free `<ORIGIN_PORT>` (B.4). Never stop another service (including a future co-hosted service) to free port 80. |
| Compose project / network | `compose.yaml` sets project name `sensor-suite-live-data-demo`; Compose creates a project-scoped default bridge network. Use explicit `-p "$RMBL_COMPOSE_PROJECT"` on every command; choose a unique project name if preflight finds a collision. No `network_mode: host` and no attachment to existing WireGuard/ingestion/proxy networks. |
| Image tags | Explicit `sensor-suite-live-data-demo-app:local` and `sensor-suite-live-data-demo-proxy:local`; check for existing tags from another stack before building; tag rollback copies only for this dashboard. |
| Gunicorn | 2 synchronous workers, 1 thread each, timeout 60 s, graceful timeout 30 s, keepalive 5 s; config in `gunicorn.conf.py` |
| Timeout chain | App S3 retrieval deadline 25 s; Gunicorn worker timeout 60 s; Nginx upstream read/send timeout 70 s; target CloudFront response timeout 80 s |
| Resource limits | `app`: 1.5 CPU / 2048 MiB (reserve 0.25 CPU / 256 MiB); `proxy`: 0.5 CPU / 128 MiB (reserve 0.05 CPU / 16 MiB). **Retain these limits unchanged so the future multi-service host keeps headroom**; verify enforcement after start. |
| Nginx rate limits | Per viewer: 60 requests/min, burst 10, 4 concurrent; aggregate: 5 requests/s, burst 10, 8 concurrent; JSON `429` with `Retry-After: 10`; static assets exempt |
| Proxy trust modes | Default `nginx/realip.conf` trusts no proxy; `compose.prod.yaml` sets `RMBL_PROXY_MODE=production` and mounts `nginx/realip.prod.conf`; startup guard rejects missing directives or wildcard trust |
| App environment | `RMBL_ENVIRONMENT=prod`, `RMBL_HOST=0.0.0.0`, `RMBL_PORT=8000`, `RMBL_APP_RATE_LIMIT_ENABLED=0`; app-level limiter disabled because Nginx enforces shared limits |
| S3 data source | Existing public URL hardcoded in `server.py`: `https://rmbl-sensor-suite-weather-telemetry-495040696980-us-west-2.s3.us-west-2.amazonaws.com`; keys `prod/station-name=.../year=YYYY/month=MM/day=DD/telemetry_YYYY-MM-DD.csv` |
| Stations | `rut241-station-001` = Research Meadow; `rut241-station-002` = billy barr |
| Ranges / limits | `6h`, `24h`, `72h`, `7d`, `30d`, `90d`, `custom`; rolling 90-day preset; maximum 91 UTC daily files; custom range maximum 30 local calendar days inclusive; minimum chart resolutions enforced |
| Frontend refresh | `Off`, `1 Minute`, `5 Minutes` default, `15 Minutes`; automatic refresh suspended for 30d/90d/custom and hidden tabs; one telemetry request per refresh; client-side wind rose, no PNG request |
| Compose minimum | **Docker Compose v2.24.4 or newer** is required for `!override`. The current `README.md` and `compose.prod.yaml` comment say v2.24.0; that claim is stale, and this runbook uses v2.24.4. |
| Health checks | App internal `/api/health`; proxy internal `127.0.0.1:8081/healthz`; neither is public through Nginx |
| Logging | Docker `json-file`, 10 MiB × 3 files per service; Nginx/Gunicorn to stdout/stderr |

### Pre-provisioning gates

- [ ] Confirm the target **existing AWS account** and region (`us-west-2` unless verified otherwise) contain the existing Sensor Suite IoT Core, S3, and ingestion infrastructure. Treat those resources as read-only boundaries: no policy, networking, or configuration changes to them are authorized by this runbook.
- [ ] Confirm owner approval and IAM permissions to provision **one new** EC2 instance named `rmbl-sensor-suite-apps` (proposed: Ubuntu Server 24.04 LTS x86_64, `t3.medium`, 30 GiB gp3, region `us-west-2` subject to confirmation), plus its new EBS/SG/tags/SSM instance profile and the new CloudFront/VPC-origin resources. Do not modify existing account resources.
- [ ] Verify an approved **existing VPC and subnet** for the new instance: VPC has an attached IGW, subnet supports CloudFront VPC origins, and free IPv4 addresses exist for the new EC2 instance and CloudFront's service-managed ENI. Do not create/modify VPCs, subnets, route tables, or IGWs.
- [ ] Confirm the new host's egress path (existing public subnet with approved auto-assigned public IPv4, or existing private subnet with existing NAT/endpoints/proxy) supports OS packages, Docker images/PyPI, repository access, S3 reads, and administration. Do not add a NAT or change existing routes/endpoints.
- [ ] Confirm administration through SSM Session Manager with a new dedicated instance profile, or another approved path; never add public SSH (`0.0.0.0/0` or `::/0`) and never reuse or broaden existing ingestion/IoT IAM roles.
- [ ] Verify `<ORIGIN_PORT>` is free on `<ORIGIN_BIND_ADDRESS>`; **do not assume port 80 is available**. If port 80 is occupied or reserved, prepare the approved operator-local override in B.4 and verify CloudFront accepts the selected origin port; never stop/rebind another listener.
- [ ] Decide Path A or Path B using section B; record the decision and any accepted residual risk. Path B also requires a public subnet/public IPv4 on the new host and the unimplemented origin-secret Nginx change.
- [ ] Plan the future shared-host isolation: future Telegraf, InfluxDB, WireGuard, and maintenance workloads must use their own Compose projects/networks and must not join the dashboard network. Verify Compose project/network/image-name collisions once any workload exists; use a unique `RMBL_COMPOSE_PROJECT` with `-p` consistently if needed.
- [ ] Confirm capacity after launch for `t3.medium` / 30 GiB gp3 and future co-hosted services: the dashboard can reserve up to 2.0 CPU and 2,176 MiB plus build/image/log overhead. Retain limits; build off-host or outside peak periods if needed; stop or follow C.5 with owner approval instead of resizing by default.
- [ ] Confirm existing S3 anonymous-read approval and bucket policy scope for the new host; do not change bucket policy, S3 gateway endpoint, route tables, or ingestion IAM.
- [ ] Confirm the Docker Engine and Docker Compose installation plan on the new Ubuntu 24.04 host, with Docker Compose **v2.24.4 or newer**. Only the new app host is installed/configured; existing account resources are untouched.
- [ ] Capture a pre-provisioning baseline of the existing account's IoT Core/S3/ingestion resources that must remain untouched, and define the post-launch check that they are unchanged. After launch, capture the new host's baseline (listeners, Docker/Compose, CPU/RAM/disk, port plan, tags).
- [ ] Confirm incremental budget/alert ownership and a teardown plan that removes only demo CloudFront/VPC-origin/origin-SG/containers/files and **never modifies existing IoT Core/S3/ingestion/VPC resources**. Retain `rmbl-sensor-suite-apps` for future services by default; terminate that new instance only with explicit owner approval after future workloads are absent. Do not open port `8000`, expose a public SSH rule, or make the origin directly reachable by all clients.

## A. Infrastructure Preflight

Complete this read-only review before provisioning anything. The target is a
**new** EC2 instance named `rmbl-sensor-suite-apps` inside the **existing AWS
account**. The existing account also contains Sensor Suite IoT Core, S3, and
ingestion infrastructure that must remain untouched. The account is "existing";
the target host is new. Record IDs and decisions in the operator worksheet; do not
invent account-specific values.

### A.1 Region and account

1. Sign in to the AWS console and select the region selector (top right).
2. Verify the existing IoT Core resources, S3 bucket, ingestion infrastructure, and
   intended existing VPC/subnet are in **US West (Oregon) `us-west-2`** unless the
   account owner has documented a different region. The new
   `rmbl-sensor-suite-apps` instance will be launched in that region. CloudFront is
   global, but EC2, VPC, S3, security groups, and CloudFront VPC origins must align
   with the intended region.
3. Confirm the S3 bucket named in `server.py` exists in the intended instance
   region. Do not modify the bucket, its policy, or ingestion resources.
4. Confirm the IAM identity can launch/tag/terminate **only the new
   `rmbl-sensor-suite-apps` instance**, create its EBS volume, dedicated security
   groups, and dedicated SSM instance profile, and create the CloudFront
   distribution/VPC origin plus service-linked role if needed. Do not use
   permissions to modify existing IoT Core, S3, ingestion, VPC, or IAM resources.
   If using AWS CLI from an operator workstation, verify with
   `aws sts get-caller-identity` (never copy credentials onto the EC2 host).

### A.2 Existing VPC/subnet selection, gateways, and IP availability

In **VPC console → Your VPCs / Subnets / Route tables / Internet gateways / NAT
gateways / Endpoints**, select and record an **owner-approved existing VPC and
subnet** for the new instance. Do not create or modify network resources:

- Record VPC ID/CIDR, candidate existing subnet ID(s), AZ, CIDR, whether the VPC is
  shared via AWS RAM, and whether the subnet is public or private. This is the new
  host's placement; do not modify existing subnets.
- Confirm the VPC has an **internet gateway attached** (required by CloudFront VPC
  origins even though it is not used to route to the origin). Do not modify the
  IGW or route tables.
- Confirm the candidate subnet supports CloudFront VPC origins and has enough
  **available IPv4 addresses** for the new EC2 instance's primary IPv4 **and** at
  least one CloudFront service-managed ENI, with headroom for future services.
  Check **Subnets → select subnet → Details → Available IPv4 addresses**. Do not
  expand the CIDR or create a subnet.
- Choose the new host's egress approach: an existing public subnet with an approved
  auto-assigned public IPv4, or an existing private subnet with an existing NAT,
  proxy, or endpoints. Record existing route tables, NAT gateway/egress proxy, and
  whether the new host can reach the internet. Do not change routes or add a NAT
  solely for this deployment.
- Record any existing S3 gateway endpoint or interface endpoints. The new host must
  use the existing approved path; do not reassociate shared route tables or change
  ingestion networking.
- Record existing `CloudFront-VPCOrigins-Service-SG` resources, free IPv4 capacity,
  and any other VPC origins. Do not modify or delete existing CloudFront resources.

### A.3 New `rmbl-sensor-suite-apps` launch plan and capacity

Record the intended launch configuration before provisioning; **do not launch during
preflight**. Provision only in section C.3 after owner approval:

- **Name / configuration:** `rmbl-sensor-suite-apps`; region `us-west-2` unless
  confirmed otherwise; official Ubuntu Server 24.04 LTS x86_64 AMI; `t3.medium`;
  **30 GiB gp3** root volume; no extra EBS volume unless separately approved.
- **Placement / addressing:** existing VPC/subnet/AZ from A.2; private IPv4 from
  that subnet; auto-assign public IPv4 only when required by the approved egress
  plan; no new Elastic IP unless separately approved.
- **Administration / security:** a new dedicated base security group
  `rmbl-sensor-suite-apps-sg` with no public inbound rules, and a new dedicated IAM
  instance profile granting SSM Session Manager core permissions only. Do not
  attach existing ingestion/IoT profiles, open public SSH, or place static AWS
  credentials on the host.

- **Capacity:** `t3.medium` provides a 2 vCPU / 4 GiB baseline with burstable CPU
  credits. The dashboard stack can consume up to 2,176 MiB (2,048 + 128 MiB) plus
  build/image/log overhead and up to 2.0 CPU limits (1.5 + 0.5) before host
  overhead. Capacity planning must also allow future Telegraf, InfluxDB, WireGuard,
  and maintenance workloads on this host. Prefer off-host image builds or
  controlled build windows. If measured headroom is insufficient, follow C.5
  rather than resizing proactively.
- **Storage:** 30 GiB gp3 must hold the OS, Docker Engine, images/build cache, and
  bounded Docker logs; monitor free space after launch. Add data volumes for future
  workloads only through separate owner-approved changes.
- **Baseline:** preflight cannot measure CPU/RAM/disk on an instance that does not
  exist yet. Capture the existing account's IoT Core/S3/ingestion state before
  launch and record the new host's baseline in C.6 after provisioning.

### A.4 Existing host connectivity, egress, and administration

The host already exists; use its current network and administrative paths. Do not
change route tables, host firewall rules, Docker networking, systemd units, or
WireGuard settings to make this deployment fit.

| Need | What to check | If unavailable |
| --- | --- | --- |
| OS package installation | Is there an existing NAT gateway, proxy, or internal apt mirror reachable from the host? | Do not add a NAT or change routes/firewall solely for this demo. Prefer prebuilt images/tools already present; resolve egress with the owner; otherwise deployment is blocked. |
| Docker image retrieval and image build | Building needs Docker Hub base images (`python:3.12-slim`, `nginxinc/nginx-unprivileged:1.27-alpine`) and PyPI (`pip install`) access, and build CPU/RAM/disk on the shared host. | Use existing egress or prebuild images off-host and `docker load` them; do not build during ingestion peaks or prune existing images. |
| Git repository access | Can the host reach the approved repository/mirror over HTTPS/SSH, or will a git bundle/archive be transferred through the approved admin channel? | Do not assume public GitHub; use an approved mirror or offline transfer. |
| S3 access | Is there an existing S3 gateway endpoint/route-table association or existing egress path to S3 used by current workloads? | Reuse it without changing shared route tables; do not create a NAT or alter ingestion routes. Otherwise deployment is blocked. |
| Host administration | Does the existing SSM/VPN/bastion path work? Do not add unrestricted SSH or reload firewall rules. | Resolve through the owner before deployment; do not change WireGuard or existing access paths. |
| Time synchronization | Verify NTP/UDP 123 or the Amazon Time Sync path is working; timestamps matter to telemetry presentation. | Resolve with owner before deploying; do not disable or reconfigure shared time sync casually. |

### A.5 S3 accessibility and policy scope (read-only)

In **S3 console**, open the existing bucket referenced by `server.py` (without
changing it or its networking):

- Confirm the bucket is in the host's region and the object key layout matches
  `prod/station-name=<station-id>/year=YYYY/month=MM/day=DD/telemetry_YYYY-MM-DD.csv`.
- Review **Permissions → Block public access** and **Bucket policy** read-only.
  Confirm anonymous reads are already approved and functional for the intended
  processed telemetry objects and used by existing ingestion without conflict.
- Check whether the public policy is scoped to the approved public prefixes rather
  than granting `s3:GetObject` on all objects; confirm public `s3:ListBucket` is not
  granted. Do not test by probing private keys; inspect the policy instead.
- Confirm any existing S3 gateway endpoint remains associated with its current route
  tables; do not add/change route-table associations or ingestion IAM for this
  dashboard. If anonymous reads are not approved/functional, mark **signed reads**
  as a separate implementation prerequisite (section G). Do not make the bucket
  public to fix access.

### A.6 CloudFront and conflict check

In **CloudFront console → Distributions / VPC origins** and **IAM**:

- Confirm permissions to create a distribution and a VPC origin (Path A), and that
  the account can create/use CloudFront's service-linked role if it does not exist.
- Confirm the existing instance's region/subnet supports CloudFront VPC origins
  (`us-west-2` is supported) and that the subnet has a free IPv4 for the VPC origin
  ENI. Confirm no existing distribution/origin conflicts with the planned VPC
  origin, security group, or hostname. CloudFront default hostname is assigned; no
  Route 53 or ACM certificate is required.
- Verify the CloudFront origin console/API supports the selected `<ORIGIN_PORT>`
  when port 80 is unavailable; if not, stop rather than freeing/changing existing
  host listeners. CloudFront connects to the existing instance; do not create a
  replacement instance for port support.
- Check whether any existing CloudFront distribution or WAF/security policy is
  intended to apply; do not modify unrelated distributions or shared policies.
- Check account quotas under **Service Quotas** if the account is near CloudFront
  distribution/origin limits.

### A.7 Existing administration and least privilege

- Keep the existing **SSM Session Manager**, VPN, or bastion path. Do not add
  public SSH, reload host firewall rules, or alter WireGuard configuration. If SSH
  is already approved, ensure TCP 22 is restricted to an existing bastion SG or
  approved VPN client CIDR; never `0.0.0.0/0` or `::/0`.
- Do not broaden or replace the existing instance profile; other shared services
  depend on it. The application currently performs anonymous HTTPS reads from S3
  and does not use AWS credentials; do not put access keys, `.aws` directories, or
  repository tokens on the host.
- Add a dedicated origin security group and CloudFront resources tagged for this
  demo; do not overwrite the shared instance's existing tags or ownership metadata.
  Do not modify shared SGs, systemd units, WireGuard config, ingestion config,
  Docker daemon settings, or route tables. Keep the dashboard isolated so it can
  be removed without terminating or rebuilding the shared host.

## B. Architecture Selection

Choose one path and record the rationale before creating AWS resources.

### Path A (recommended): CloudFront VPC origin to the existing shared EC2 host

**How it works:** The existing shared EC2 instance stays in its current VPC and
subnet. CloudFront creates a service-managed elastic network interface (ENI) in
the host's subnet and connects to the existing instance's private IP over the VPC
origin path. CloudFront terminates viewer HTTPS and forwards plain HTTP to Nginx
on the selected host origin port. A dedicated origin security group attached to
the existing instance allows that port only from CloudFront's service-managed
security group named `CloudFront-VPCOrigins-Service-SG-...` (confirmed after the
VPC origin is created), subject to the additive-SG check in C.4. No dedicated
instance, subnet, or replacement host is provisioned.

**Prerequisites:**

- Existing shared EC2 instance running and in `Active` state in its current VPC;
  VPC has an internet gateway attached; the host's subnet is supported for
  CloudFront VPC origins and has at least one free IPv4 address for the CloudFront
  service-managed ENI. The instance already has its own IPv4 address.
- Verified free `<ORIGIN_PORT>` on `<ORIGIN_BIND_ADDRESS>` and approved local
  override if port 80 is unavailable (B.4); confirmation that CloudFront accepts
  the selected origin port. Never stop an existing service to free port 80.
- Existing/approved administration path and a plan for package/image/build/Git/S3
  access through existing host egress; do not create a NAT, change routes, or
  restart Docker.
- IAM permissions for CloudFront VPC origin/distribution and dedicated SG; account
  service-linked role availability; approval to attach the dedicated SG to the
  existing host.
- Measured host CPU/RAM/disk headroom for the retained container limits and build
  overhead while preserving Telegraf/InfluxDB/WireGuard/private/ingestion
  workloads; otherwise stop and follow C.5 instead of resizing by default.
- `nginx/realip.prod.conf` configured for the immediate CloudFront VPC origin
  ENI/subnet network, not public CloudFront edge ranges; prefer exact VPC origin
  ENI addresses on a shared subnet.

**Operational complexity and recurring costs:** Moderate CloudFront/VPC-origin
setup; no new EC2 instance, EBS volume, public IPv4, NAT, or ALB is created by
this runbook. The shared EC2/EBS already incur cost; incremental costs may include
CloudFront requests/transfer, S3 requests, and any demo-created resources; see
section H. VPC origin creates a service-managed ENI in the subnet at no separate
address charge per AWS VPC origin documentation; verify current pricing.

**Tradeoffs:** Fits the existing shared-host architecture only if the host has
safe headroom and a compatible current VPC/subnet placement. If the host's subnet
has no egress and no approved way to install packages/images or transfer artifacts,
Path A is blocked without new infrastructure approval. Shared-host contention,
port conflicts, additive security-group exposure, and WireGuard/ingestion impact
must be checked before deployment. Do not provision a dedicated instance or
relocate the host to make Path A fit.

**Transport security and residual risk:** Viewer-to-CloudFront is HTTPS. The
CloudFront-to-origin leg is HTTP on the selected origin port over the VPC origin
path; it is protected by the dedicated SG restriction to CloudFront's
service-managed SG and the Nginx allowlist, provided existing attached SGs do not
already expose that port broadly. There is no TLS listener inside Nginx; if
end-to-end TLS to the origin is required, that is a separate design change
(certificate/domain/listener) not present in this stack.

### Path B (fallback): CloudFront custom origin on the existing shared host

**How it works:** The **existing shared EC2 instance** must already be in a public
subnet with a route to an internet gateway and an existing public IPv4/DNS name.
CloudFront connects to that existing public DNS name on the selected origin port.
The dedicated origin security group allows that port only from the AWS managed
prefix list **`com.amazonaws.global.cloudfront.origin-facing`** (IPv4), subject to
the additive-SG check. CloudFront must send an additional secret origin header;
Nginx must verify it. Do not move the shared host, assign a new Elastic IP, or
provision a dedicated instance to use Path B.

**Why this is a fallback:** It exposes the shared EC2 public IPv4 endpoint and
sends the CloudFront-to-origin request over the public internet without TLS. The
prefix list and secret header restrict reachability but do not provide
confidentiality. It also adds EC2 internet data transfer charges (the public IPv4
cost may already be incurred by the shared host) and a larger public attack surface
if security-group or header checks are misconfigured. Existing shared services
would share that public endpoint exposure.

**Prerequisites:**

- Existing shared EC2 host already in a public subnet with IGW route and existing
  public IPv4/DNS name; no new public IPv4/EIP or instance. Existing SG must not
  already expose the selected origin port broadly; SG rules are additive.
- Verified free `<ORIGIN_PORT>` on `<ORIGIN_BIND_ADDRESS>` and approved local
  override if port 80 is occupied (B.4), plus confirmation CloudFront accepts the
  selected origin port. Never stop an existing listener.
- Dedicated SG ingress for the selected origin port from
  `com.amazonaws.global.cloudfront.origin-facing` only; no `0.0.0.0/0` or `::/0`
  ingress; no public port 8000/8080/8081; no unrestricted SSH; do not edit existing
  shared SGs.
- CloudFront origin custom header containing a high-entropy secret (for example
  `X-RMBL-Origin-Verify`), and an Nginx check that rejects requests without the
  exact value.
- `nginx/realip.prod.conf` configured from AWS's **`CLOUDFRONT_ORIGIN_FACING`**
  public ranges (not `CLOUDFRONT` edge ranges and not VPC private ranges). Verify
  the current ranges from `https://ip-ranges.amazonaws.com/ip-ranges.json` using
  `service == "CLOUDFRONT_ORIGIN_FACING"`; the managed prefix list is authoritative
  for the security group. Do not hardcode ranges from this document.
- Use existing host egress for setup; do not change routes/firewall or add a NAT.
  Preserve existing services and WireGuard; do not restart Docker for this path.

**Required application/configuration changes for Path B — NOT implemented:**

Current `nginx/nginx.conf` has no origin-secret check, and `compose.prod.yaml` only
mounts `nginx/realip.prod.conf`. Path B is **not deployable** until a separately
authorized change adds all of the following:

1. An operator-supplied, gitignored secret file mounted read-only into the proxy
   (for example a generated `nginx/origin-verify.prod.conf` containing an Nginx
   `map` from `$http_x_rmbl_origin_verify` to an allowed value). The secret must not
   be committed, placed in shell history, logged, or passed to the app.
2. A server-level guard in `nginx/nginx.conf` that returns `404`/`403` unless the
   header matches the configured value; strip the header before proxying.
3. A startup guard (similar to `40-verify-realip.sh`) that refuses to start if the
   secret is missing/placeholder; add the corresponding mount/environment to
   `compose.prod.yaml`.
4. Local proxy tests for missing/wrong/correct header, log-redaction checks, and
   updates to the README/runbook.

Do not implement these changes under Task 6. Treat Path B as a documented fallback
that requires explicit authorization and a new review.

**Path B transport security and residual risks:** Viewer-to-CloudFront is HTTPS;
CloudFront-to-origin is cleartext HTTP across the public internet. The prefix list
limits source networks and the secret header blocks requests that bypass the
distribution, but an observer on the origin path could read metadata/telemetry. The
dashboard data is public, but the origin secret itself must be protected. Record
acceptance of these risks if Path B is ever authorized; do not open the origin to
all clients.

### B.3 Egress and installation matrix (both paths, existing host)

| Activity | Path A VPC origin approach | Path B custom-origin fallback |
| --- | --- | --- |
| OS updates / tools / Docker | Existing host egress/NAT/proxy/mirror; do not install/upgrade Docker or reboot without owner approval | Existing public-subnet egress (billable transfer); do not change networking |
| Pull base images / `pip install` during Docker build | Existing egress or prebuild images off-host and transfer/`docker load`; preserve disk/CPU headroom | Same |
| Retrieve repository | Existing GitHub/mirror access or offline git bundle via approved admin path | Same |
| Runtime S3 reads | Existing S3 gateway endpoint/route table or existing egress; do not change shared routes or endpoints | Same; do not change S3 policy/IAM used by ingestion |
| Administration | Existing SSM/VPN/bastion; do not add SSH/firewall rules or restart WireGuard/Docker | Same |
| NAT gateway / host firewall / routes | Do **not** add a NAT, edit firewall rules, or change routes solely for this deployment | Same; no route/firewall changes |

### B.4 Shared-host origin port (do not assume port 80)

The checked-in `compose.prod.yaml` hardcodes `ports: !override ["80:8080"]`.
On the shared host:

1. Inspect listeners before deployment on both TCP/UDP (`sudo ss -ltnup`), Docker
   container port bindings (`sudo docker ps --format '{{.Names}}\t{{.Ports}}'`),
   and existing Compose projects. Check ports 80, 443, 8080, 8081, 8000, WireGuard,
   and the candidate `<ORIGIN_PORT>`. Do not stop, restart, or rebind an existing
   listener to free port 80.
2. If the chosen port is free, use it. If port 80 is occupied—or if binding a
   specific host address is preferable to `0.0.0.0`—create an **operator-local
   Compose override outside the repository** (for example
   `/etc/rmbl-demo/compose.shared-host.yaml`, root-owned, never committed):

   ```yaml
   services:
     proxy:
       ports: !override
         - "<ORIGIN_BIND_ADDRESS>:<ORIGIN_PORT>:8080"
   ```

   Fill in verified values; do not add `network_mode: host` or change container
   port `8080`. `<ORIGIN_BIND_ADDRESS>` must be reachable from CloudFront on the
   existing host (typically the existing instance's private IPv4 for Path A; use
   `0.0.0.0` only if required and after confirming the SG restrictions and
   additive-SG check). Never bind `127.0.0.1` for a direct CloudFront origin, and do
   not bind a WireGuard/tunnel interface or another service's address.
3. Include the override on every production Compose command when used:
   `sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml -f /etc/rmbl-demo/compose.shared-host.yaml ...`.
   `!override` still requires Compose v2.24.4 or newer. Do not edit the tracked
   `compose.prod.yaml` to work around a busy port without an approved commit.
4. CloudFront origin domain/port: if `<ORIGIN_PORT>` is not 80, include the port in
   the origin domain (for example `<instance-private-dns>:<ORIGIN_PORT>`) or use
   the console's port setting if available. Verify the CloudFront VPC origin (Path
   A) or custom origin (Path B) accepts that port for the existing instance. If it
   does not, stop and resolve with the owner; do not free port 80, move the host,
   or provision a dedicated instance.
5. Add the selected port to the **new dedicated** origin security group's inbound
   rule for the CloudFront source only. Because security groups are additive, check
   every SG already attached to the shared instance: if any existing rule already
   allows `<ORIGIN_PORT>` from a broad or untrusted source, choose a different free
   port not exposed by existing SGs or stop for architecture review. Do not edit
   shared SGs; rules needed by existing services must remain intact.

### B.5 Compose project, network, resource, and service isolation

- **Project name collision:** `compose.yaml` fixes the default project name
  `sensor-suite-live-data-demo`. Before deploying, run `sudo docker compose ls -a`,
  inspect container labels (`com.docker.compose.project`), `sudo docker network ls`,
  and `sudo docker image ls`. If the project name, network, container name, or
  image tags collide with an unrelated stack, choose a unique project name (for
  example `rmbl-public-dashboard-<site>`) and export it for every command:

  ```bash
  export RMBL_COMPOSE_PROJECT="rmbl-public-dashboard-<site>"
  ```

  Use `-p "$RMBL_COMPOSE_PROJECT"` on every `docker compose` invocation (including
  status, logs, exec, restart, and `down`). Never remove, rename, or stop another
  project's containers/network to resolve a collision.
- **Network isolation:** Compose creates a project-scoped bridge network
  (`<project>_default`). The public `proxy` is the only dashboard service with a
  host-published port; `app` listens on `app:8000` only inside that network. Do not
  use `network_mode: host`, do not add the public dashboard to an existing
  WireGuard/Telegraf/InfluxDB/private-app/shared-proxy network, and do not connect
  future services to the dashboard project network. Verify after start that both
  dashboard containers are attached only to `<project>_default`.
- **Resource limits:** retain `app` 1.5 CPU / 2048 MiB (reserve 0.25 CPU / 256 MiB)
  and `proxy` 0.5 CPU / 128 MiB (reserve 0.05 CPU / 16 MiB) unchanged. Do not raise
  or remove limits on the shared host; verify enforcement in `docker inspect`.
  Confirm headroom for existing workloads; if insufficient, follow C.5 instead of
  resizing or starving ingestion.
- **Existing services and WireGuard:** do not stop/restart/remove Telegraf,
  InfluxDB, WireGuard, the private station maintenance application, shared reverse
  proxies, or any ingestion container/unit. Do not edit WireGuard configuration,
  systemd units, host firewall/iptables/nftables/UFW, routing, sysctl/ip_forward,
  Docker daemon settings, or route tables. Do not restart Docker Engine or reboot
  the host without owner approval and a maintenance window. Do not run global
  `docker system prune`/`volume prune` or remove shared images.
- **Scope boundary:** this runbook deploys only the isolated public dashboard. It
  does not implement or reconfigure the future Telegraf, InfluxDB, WireGuard, or
  private maintenance application architecture; future services must choose their
  own project and network names and must not join this dashboard's network.

## C. Existing Shared EC2 Host Preparation (No New Instance)

These steps prepare the **existing shared EC2 instance** and add only the approved
demo-specific security group/network entry. Do not launch a replacement or
dedicated instance, create an AMI, attach/resize EBS, move subnets, or change the
host's OS/runtime. Values in angle brackets are operator-supplied; do not guess.

### C.1 Confirm host identity and ownership

In **EC2 → Instances**, select `<EXISTING_EC2_INSTANCE_ID>` and record: current
name, owner/admin contact, VPC/subnet/AZ, private IPv4/DNS, existing public
IPv4/DNS (if any), instance type, OS/AMI, architecture, all attached security
groups, EBS volumes, existing tags, and current status. Confirm the host is
`Running` with status checks passing and that the owner approves deploying this
isolated Compose project onto it. Do not terminate, stop, reboot, resize, replace,
reimage, or re-tag shared resources.

### C.2 Capture the shared-host baseline and inspect capacity (read-only)

Run these read-only checks through the approved administration path. Save the
baseline in a root-only operator file outside the repository; do not paste keys,
tokens, or viewer IPs into reports.

```bash
date -u; hostname; uname -m
lsb_release -a 2>/dev/null || cat /etc/os-release
nproc; uptime; free -h; df -h /; df -h /var/lib/docker 2>/dev/null || true; lsblk
sudo docker version; sudo docker compose version
sudo docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}\t{{.Ports}}'
sudo docker compose ls -a
sudo docker network ls; sudo docker image ls
sudo docker stats --no-stream
sudo ss -ltnup
systemctl list-units --type=service --state=running --no-pager
command -v wg >/dev/null && sudo wg show
```

Interpret and record the baseline:

- Existing containers/services (Telegraf, InfluxDB, WireGuard, private maintenance
  app, shared reverse proxies, ingestion): names, health, restart counts, port
  bindings, resource use. Do not stop or restart them.
- `sudo wg show` is read-only; note interface/peer handshake status without
  publishing sensitive endpoints/keys. Do not edit WireGuard config or restart it.
- CPU/RAM/disk/load and burstable-credit headroom. The dashboard limits total up
  to 2.0 CPU and 2,176 MiB plus Docker/build/log overhead. If idle headroom is not
  clearly sufficient for existing workloads, stop and use C.5; do not prune shared
  images/volumes or stop ingestion to make room.
- Existing TCP/UDP listeners and Docker port bindings, especially 80, 443, 8080,
  8081, 8000, WireGuard, and candidate `<ORIGIN_PORT>`. Map any listener to its
  owner; never free a port by stopping/rebinding another service.
- Compose project/network/image collisions (`sensor-suite-live-data-demo` and its
  default network/image tags). Record whether a unique `RMBL_COMPOSE_PROJECT` is
  required (B.5).
- Confirm the existing admin path and IAM instance profile remain unchanged. Do not
  run `apt-get upgrade`, reboot, reload firewall, change sysctl/routes, or restart
  Docker as part of baseline capture.

### C.3 Docker Engine and Compose readiness on a shared host

- Verify `sudo docker info` succeeds and existing containers are healthy. If Docker
  Engine is not installed, **stop**: installing Docker on a host running WireGuard
  and ingestion can alter iptables/routing and requires owner approval, a
  maintenance window, and WireGuard/ingestion validation. Do not install it as a
  side effect of this runbook.
- Do not restart `docker.service`/`containerd.service`, change `daemon.json`, or
  upgrade Docker Engine on the shared host without owner approval; a daemon restart
  can disrupt every container and the ingestion pipeline.
- Verify `sudo docker compose version` is **v2.24.4 or newer** (section D.4). If an
  upgrade is needed, schedule it with the owner; upgrading the Compose plugin may
  avoid a daemon restart, but still verify existing services before/after. Do not
  use legacy `docker-compose` v1.
- Use only `sudo docker compose -p "$RMBL_COMPOSE_PROJECT" ...` for this project;
  never run project-wide cleanup flags against the shared Docker daemon.

### C.4 Create and attach the dedicated origin security group

1. Open **EC2 → Network & Security → Security Groups → Create security group**.
   Name: `rmbl-demo-origin-sg`; description: `RMBL public demo origin on shared
   host`; VPC: the existing host's `<VPC_ID>`. Tag it for this demo only.
2. **Inbound rules:** add **only** the selected `<ORIGIN_PORT>` (not automatically
   80) later:
   - **Path A:** after creating the CloudFront VPC origin (F.1), source =
     Security group `CloudFront-VPCOrigins-Service-SG-...` created by CloudFront.
   - **Path B:** source = Prefix list `com.amazonaws.global.cloudfront.origin-facing`
     (IPv4), only after the unimplemented origin-secret change is separately
     authorized.
   - Do not add `0.0.0.0/0`, `::/0`, port 8000/8080/8081, or port 22. Keep existing
     administration paths; do not add public SSH.
3. **Additive-SG check before attaching:** list **every** security group attached
   to `<EXISTING_EC2_INSTANCE_ID>` and inspect effective ingress for
   `<ORIGIN_PORT>`. Security-group rules are additive—adding `rmbl-demo-origin-sg`
   cannot close an ingress rule already allowed by another attached SG. If any
   existing SG permits `<ORIGIN_PORT>` from broad/untrusted CIDRs, choose a
   different verified free port not exposed by existing SGs or stop for owner
   architecture review. Never edit, detach, or delete shared SGs to work around
   this; doing so could disrupt existing services or WireGuard.
4. **Attach** `rmbl-demo-origin-sg` to the existing instance only with explicit
   owner approval (record approval and date). Do not touch existing SG
   associations, CloudFront's service-managed SG itself, or any shared SG rules.
   Outbound rules on the new SG do not restrict traffic already allowed by shared
   SGs; do not change shared egress rules.
5. Verify existing listeners/services and WireGuard/ingestion are unchanged after
   the SG association change; no reboot or container restart is needed.

### C.5 Evaluate resizing only when necessary

Do not resize, stop/start, or replace the shared instance as part of initial
deployment. Use measured baseline data from C.2 to decide:

- If existing workloads plus the dashboard's retained limits (2.0 CPU / 2,176 MiB
  plus build/image/log overhead) fit with safe memory, disk, and CPU headroom,
  proceed without resizing.
- If headroom is insufficient, stop. Prefer non-disruptive measures first: build
  images off-host/load prebuilt images, schedule deployment outside ingestion
  peaks, and avoid concurrent 90-day requests. Never stop ingestion, WireGuard,
  Telegraf, InfluxDB, or the private maintenance app to free resources.
- Resizing the EC2 instance type requires stopping and starting the host, may
  interrupt WireGuard connectivity and ingestion, changes the host's public
  IPv4 unless an EIP is used, and increases cost. Treat it as a separate
  owner-approved infrastructure change with a maintenance window, pre-change
  snapshot/backup per owner policy, WireGuard/ingestion validation, and explicit
  before/after measurements. Do not provision a dedicated EC2 instance instead.

### C.6 Post-preparation checks

- [ ] Existing shared EC2 instance is unchanged (state, type, EBS, public IP,
      subnet, tags, existing SG associations, instance profile).
- [ ] Baseline recorded: CPU/RAM/disk headroom, listeners, Compose projects,
      Docker networks, image tags, WireGuard handshakes, ingestion health/restarts.
- [ ] Selected `<ORIGIN_PORT>` is free on `<ORIGIN_BIND_ADDRESS>` and CloudFront
      port support is confirmed; port 80 was not assumed or freed by stopping a
      service.
- [ ] Dedicated `rmbl-demo-origin-sg` created and attached only if approved;
      additive-SG check shows no existing SG exposes `<ORIGIN_PORT>` broadly; no
      shared SG was edited.
- [ ] Project/network collision decision recorded (`RMBL_COMPOSE_PROJECT`).
- [ ] Docker/Compose ready (Compose >= 2.24.4) without daemon restart; no host
      reboot, firewall/route/systemd/WireGuard/ingestion changes.

## D. Shared-Host Preparation and Deployment Commands

Run these commands on the **existing shared EC2 host** through the approved
administration path. Prefer the existing SSM session or VPN/bastion; do not enable
public SSH or change firewall rules just for setup. Replace placeholders with
verified values. Commands use `sudo` rather than adding the login user to the
`docker` group (that group is root-equivalent). Read section B.4/B.5 before any
Compose command and keep `RMBL_COMPOSE_PROJECT` set consistently.

### D.1 Connect and verify the shared host without disrupting it

```bash
# Examples; use the approved existing method:
# aws ssm start-session --target <EXISTING_EC2_INSTANCE_ID> --region us-west-2
# or existing SSH via bastion/VPN

lsb_release -a 2>/dev/null || cat /etc/os-release
uname -m; dpkg --print-architecture 2>/dev/null || true
timedatectl status
nproc; free -h; df -h /; df -h /var/lib/docker 2>/dev/null || true; uptime
sudo systemctl is-active docker
sudo docker info --format 'ServerVersion={{.ServerVersion}} CgroupVersion={{.CgroupVersion}}'
```

Verify OS/architecture, NTP/timezone, Docker status, memory, disk, and load. Do
not set the timezone, change time sync, run `apt-get upgrade`, install packages, or
reboot on the shared host as part of this runbook. If security updates or a reboot
are required, stop and schedule them with the owner and WireGuard/ingestion owners
in a maintenance window; do not initiate them during deployment. If the host OS or
architecture differs from the Ubuntu/x86_64 examples, adapt commands with the
owner rather than reimaging or replacing the host. If Docker is not installed,
follow C.3 and stop unless separately authorized.

### D.2 Verify existing egress and package/image sources (read-only)

Confirm the existing host can reach what it already needs without changing routes,
firewall, proxy settings, or adding NAT. If checks fail, use prebuilt images/
offline transfer through the approved admin path (D.6) or stop; do not alter shared
networking:

```bash
getent hosts registry-1.docker.io auth.docker.io pypi.org files.pythonhosted.org
curl -sS -o /dev/null --max-time 10 https://registry-1.docker.io/v2/ && echo "Docker registry reachable (HTTP response; 401 challenge is normal)"
curl -fsSI --max-time 10 https://pypi.org/simple/ >/dev/null && echo "PyPI reachable"
```

Do not edit apt proxy configuration, Docker proxy settings, `/etc/hosts`, firewall
rules, or route tables on the shared host. If a proxy already exists, use its
approved existing configuration; do not hardcode credentials. Check the existing
Git host/mirror method in D.6. Prefer prebuilding images on an approved workstation
and transferring them over the approved admin channel if host egress or disk/CPU
headroom is limited.

### D.3 Verify Docker Engine; do not reinstall or restart it on the shared host

Docker Engine is expected to already be installed for the shared container host.
Verify it read-only:

```bash
sudo systemctl is-active docker
sudo docker --version
sudo docker info --format 'ServerVersion={{.ServerVersion}} CgroupVersion={{.CgroupVersion}}'
sudo docker compose version
```

Do **not** run a Docker install/upgrade, edit `daemon.json`, restart
`docker.service`/`containerd.service`, or run `systemctl enable --now` against an
already-running daemon on this host; those actions can restart existing containers,
alter iptables/routing, and disrupt WireGuard or ingestion. If Docker Engine is
absent or needs an upgrade, stop and obtain owner approval plus a maintenance
window; installing Docker on a host with WireGuard/ingestion requires explicit
WireGuard/iptables/ingestion validation. Use Docker's official repository for the
host's actual OS only after that approval; avoid distro `docker.io` and legacy
`docker-compose` v1. Keep all existing containers running.

### D.4 Verify the required Docker Compose version

`compose.prod.yaml` uses the `!override` YAML merge tag. `!override` entered
Compose through `compose-go` v2.0.0-rc.3, first shipped in Docker Compose
**v2.24.4**; earlier versions (including v2.24.0) cannot be relied on. The other
Compose features used here (`name`, `depends_on` with `condition: service_healthy`,
healthchecks, `read_only`, `tmpfs`, `cap_drop`, `security_opt`,
`deploy.resources.limits/reservations`, and `json-file` logging options) are
supported by Docker Compose v2 well before v2.24.4; `!override` is the feature
that establishes this minimum. Verify and fail closed:

```bash
sudo docker compose version
COMPOSE_VERSION="$(sudo docker compose version --short | sed 's/^v//')"
echo "Docker Compose: $COMPOSE_VERSION"
if ! dpkg --compare-versions "$COMPOSE_VERSION" ge "2.24.4"; then
  echo "ERROR: Docker Compose >= 2.24.4 is required for compose.prod.yaml !override" >&2
  exit 1
fi
```

If it is older, do not force an unapproved upgrade on the shared host. Obtain owner
approval and a maintenance window, verify existing containers/WireGuard/ingestion
before and after, and upgrade only the Compose plugin from Docker's repository
(`sudo apt-get update && sudo apt-get install --only-upgrade docker-compose-plugin`)
if that is the approved method; re-check the version. Do not restart the Docker
daemon as part of the plugin upgrade unless separately approved. Do not remove
`!override` from `compose.prod.yaml` without an approved configuration change
(standard merge would append port 80 alongside the local loopback port 8080).

```bash
sudo systemctl status docker --no-pager
```

### D.5 Create an isolated deployment directory

Verify `/opt/rmbl-sensor-suite-demo` is not already used by another application or
existing checkout; if it is, stop or choose an owner-approved unique path and use
it consistently. Do not overwrite, delete, or share an existing project directory.

```bash
ls -ld /opt/rmbl-sensor-suite-demo 2>/dev/null || true
sudo install -d -m 0755 /opt/rmbl-sensor-suite-demo
sudo chown "$USER:$USER" /opt/rmbl-sensor-suite-demo
cd /opt/rmbl-sensor-suite-demo
```

Do not create `.env`, `.aws`, or credential files in this directory. The only
operator-created file in the repository checkout is the gitignored
`nginx/realip.prod.conf` (section E). If a shared-host port override is needed,
store it outside the repository (for example root-owned
`/etc/rmbl-demo/compose.shared-host.yaml`, B.4), not as an untracked file in the
checkout. Do not create extra volumes or bind mounts for existing services.

### D.6 Retrieve the repository without assuming public GitHub

Choose the option approved for the account. Never put tokens, deploy keys, or
passwords in a clone URL, script, or shell history.

**Option 1 — approved HTTPS mirror/public repository (only if confirmed):**

```bash
# Confirm public access without prompting for credentials before using this:
GIT_TERMINAL_PROMPT=0 git ls-remote <APPROVED_REPO_URL> HEAD
git clone <APPROVED_REPO_URL> /opt/rmbl-sensor-suite-demo
```

**Option 2 — private repository with a read-only SSH deploy key:**

```bash
# Key file lives outside the repository, mode 0600, and is removed/revoked later.
chmod 600 ~/.ssh/rmbl_readonly_deploy_key
eval "$(ssh-agent -s)"
ssh-add ~/.ssh/rmbl_readonly_deploy_key
git clone git@github.com:<ORG_OR_USER>/<REPO>.git /opt/rmbl-sensor-suite-demo
ssh-add -D
ssh-agent -k
```

Use a read-only deploy key scoped to this one repository. Do not copy the private
key into the checkout or enable a shell history credential.

**Option 3 — no repository egress: approved offline transfer:**

On a workstation with an approved clone, create a verified git bundle or archive
and transfer it through the approved admin/bastion/VPN/S3 workflow (do not put AWS
credentials on the EC2 host to move it):

```bash
# On the approved workstation:
git -C <approved-clone> fetch --all --tags --prune
git -C <approved-clone> rev-parse <APPROVED_COMMIT_SHA>
git -C <approved-clone> bundle create rmbl-sensor-suite-demo.bundle --all
sha256sum rmbl-sensor-suite-demo.bundle
```

Transfer the bundle and checksum through the approved channel, verify the checksum,
then on the host:

```bash
git clone /path/to/rmbl-sensor-suite-demo.bundle /opt/rmbl-sensor-suite-demo
cd /opt/rmbl-sensor-suite-demo
git fetch origin --tags
```

If images are prebuilt for a no-egress host, transfer exported image archives
through the same approved channel and `sudo docker load -i <archive.tar>` them;
the source checkout still supplies Compose/Nginx configuration.

### D.7 Select and verify the explicitly approved commit

```bash
cd /opt/rmbl-sensor-suite-demo
git fetch --tags --prune origin
git checkout --detach "<APPROVED_COMMIT_SHA>"
git rev-parse HEAD
git log -1 --format='%H %cI %s'
```

Verify the checked-out hash exactly equals `<APPROVED_COMMIT_SHA>`, and verify
repository integrity and clean tracked state:

```bash
test "$(git rev-parse HEAD)" = "<APPROVED_COMMIT_SHA>"
git status --porcelain          # expect no tracked modifications
git fsck --full --no-dangling
git ls-files --error-unmatch \
  compose.yaml compose.prod.yaml Dockerfile gunicorn.conf.py \
  nginx/nginx.conf nginx/realip.prod.conf.example \
  nginx/docker-entrypoint.d/40-verify-realip.sh
git check-attr eol -- \
  compose.yaml compose.prod.yaml Dockerfile gunicorn.conf.py \
  nginx/nginx.conf nginx/realip.conf nginx/docker-entrypoint.d/40-verify-realip.sh \
  server.py
```

Expected `git check-attr` output is `eol: lf` for those paths. Also verify the
entrypoint script has no carriage returns and check the repository's tracked file
mode:

```bash
if grep -q $'\r' nginx/docker-entrypoint.d/40-verify-realip.sh; then
  echo "ERROR: CRLF found in entrypoint" >&2
else
  echo "entrypoint is LF"
fi
git ls-files -s nginx/docker-entrypoint.d/40-verify-realip.sh
```

Do not edit tracked files on the host to fix permissions/line endings; fix them in
an approved commit. The Nginx Dockerfile applies `--chmod=0755` when copying the
entrypoint regardless of host mode.

### D.8 Record the rollback point

Before building, record the currently deployed commit/image if replacing an
existing dashboard deployment. For a first deployment, save
`<APPROVED_COMMIT_SHA>` in the operator worksheet. On the shared host, verify the
local image tags belong to this dashboard and are not used by another project
before retagging; do not overwrite unrelated images. For updates, tag the current
dashboard images before rebuilding:

```bash
OLD_SHA="$(git rev-parse HEAD)"
sudo docker image tag sensor-suite-live-data-demo-app:local \
  "sensor-suite-live-data-demo-app:rollback-${OLD_SHA:0:12}" || true
sudo docker image tag sensor-suite-live-data-demo-proxy:local \
  "sensor-suite-live-data-demo-proxy:rollback-${OLD_SHA:0:12}" || true
```

### D.9 Validate, build, and start the stack on the shared host

**Complete section E.1 first** so `nginx/realip.prod.conf` exists. The production
override mounts that file read-only; starting without it can cause Docker to create
a directory at that path and Nginx startup to fail. Set the project name once for
the session (from B.5; use the unique name if a collision was found):

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"
```

If an operator-local port override is required (B.4), append
`-f /etc/rmbl-demo/compose.shared-host.yaml` to every production Compose command
below. Before building or starting, confirm `<ORIGIN_PORT>` is still free and that
existing services are healthy; do not stop/restart other containers or Docker.

Validate the merged production configuration before building:

```bash
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml config --services
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml config > /tmp/rmbl-compose.prod.rendered
grep -nE 'published|target|8000|8080|realip|RMBL_PROXY_MODE|image:|name:' /tmp/rmbl-compose.prod.rendered
```

Confirm from the rendered config:

- Services are exactly `app` and `proxy`; project/network names are unique and
  project-scoped; there is no `network_mode: host` or shared external network.
- `app` has no host-published ports; it only exposes port `8000` internally.
- `proxy` publishes **only** the selected `<ORIGIN_BIND_ADDRESS>:<ORIGIN_PORT>` to
  container port `8080` (or host port 80 only if verified free); the base
  `127.0.0.1:8080` and `80:8080` defaults are replaced by `!override`. Ports
  8000, 8080 (host), and 8081 are not published.
- `proxy` mounts `./nginx/realip.prod.conf:/etc/nginx/realip.conf:ro` and has
  `RMBL_PROXY_MODE: production`.
- Resource limits remain 1.5 CPU / 2048M (`app`) and 0.5 CPU / 128M (`proxy`).

Prefer prebuilt images transferred from an approved build host when shared-host
egress or build headroom is limited. If building on the shared host, do it outside
ingestion peaks, verify disk/CPU headroom, and do not prune existing images/cache.
If egress and preloaded images are unavailable, stop; do not add a NAT or alter
networking solely for this deployment. Build/start only this project:

```bash
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml build
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps
```

Do not add `--remove-orphans` or run `down` for another project. Do not restart
Docker Engine. Verify startup, the proxy guard, and that existing services did not
restart:

```bash
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --tail=100 proxy
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --tail=100 app
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml exec -T proxy nginx -t
sudo docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}\t{{.Ports}}'
```

`nginx -t` should succeed after the entrypoint guard; if the guard failed, the proxy
container will have exited with an error about missing/wildcard `set_real_ip_from`
or missing `real_ip_header`/`real_ip_recursive` directives. Fix
`nginx/realip.prod.conf` rather than disabling the guard.

Check only the intended dashboard ports are published, and verify network/limits:

```bash
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml port proxy 8080
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml port app 8000
sudo ss -ltnup | grep -E ':(80|443|8000|8080|8081|<ORIGIN_PORT>)\b' || true
sudo docker inspect --format '{{.Name}} networks={{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}} memory={{.HostConfig.Memory}} nanocpus={{.HostConfig.NanoCpus}}' \
  "$(sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps -q app)" \
  "$(sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps -q proxy)"
```

Expect a Docker proxy listener only on the selected `<ORIGIN_BIND_ADDRESS>:<ORIGIN_PORT>`
(never 8000/8080/8081), both containers attached only to the project-scoped
network, limits matching `app` 1.5 CPU / 2048M and `proxy` 0.5 CPU / 128M, and all
pre-existing listeners/services, WireGuard handshakes, and ingestion health
unchanged from the C.2 baseline. Local host checks such as
`curl -fsS http://<ORIGIN_BIND_ADDRESS>:<ORIGIN_PORT>/ | head` (use the actual
listening address/port) verify static content only; direct host requests are not
the production viewer path and should not be used for load or rate-limit testing.
Recheck `sudo wg show`, existing container health/restart counts, and `docker stats`
before proceeding; stop and roll back if any shared service was affected.

### D.10 Verify S3 connectivity from inside the app container (read-only)

This command uses only the application's existing public HTTP reader and prints
day/status/byte count—not credentials or bucket URLs. It performs HEAD requests
for today and yesterday UTC for one station (read-only; no object modification):

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
# Append -f /etc/rmbl-demo/compose.shared-host.yaml if the port override is used.
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml exec -T app python - <<'PY'
import urllib.request
from datetime import datetime, timedelta, timezone
import server

for offset in (0, 1):
    day = (datetime.now(timezone.utc) - timedelta(days=offset)).date()
    url = server.build_daily_object_url("prod", "rut241-station-001", day)
    request = urllib.request.Request(url, method="HEAD")
    try:
        with urllib.request.urlopen(request, timeout=6) as response:
            print(day.isoformat(), response.status, response.headers.get("Content-Length"))
    except Exception as error:
        print(day.isoformat(), type(error).__name__, getattr(error, "code", "no-code"))
PY
```

Expected: one or both days return HTTP 200 (today's object may not exist yet shortly
after UTC midnight; yesterday should normally exist). A 403/404 from both days means
check existing S3 network path/DNS, bucket policy/public-read approval, and region.
Do not make the bucket public, change its policy, edit shared route tables/S3
endpoints, or modify ingestion IAM to fix this; if signed reads are required, treat
that as a separate code/IAM prerequisite (section G). This read-only check uses only
the existing public reader and does not alter ingestion or S3 objects.

Also verify the public liveness route is **not** reachable through the proxy; it is
internal only. Use the container health check instead:

```bash
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
# Append -f /etc/rmbl-demo/compose.shared-host.yaml if the port override is used.
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml exec -T proxy wget -qO- http://127.0.0.1:8081/healthz
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml exec -T app python -c \
  "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3).read().decode())"
```

## E. Production Application Configuration

### E.1 Create `nginx/realip.prod.conf` (required, operator-supplied, gitignored)

`compose.prod.yaml` mounts `./nginx/realip.prod.conf` over `/etc/nginx/realip.conf`
and sets `RMBL_PROXY_MODE=production`. The entrypoint guard
`nginx/docker-entrypoint.d/40-verify-realip.sh` refuses to start unless the file
contains at least one `set_real_ip_from`, does **not** contain `0.0.0.0/0` or
`::/0`, and contains exactly:

```nginx
real_ip_header X-Forwarded-For;
real_ip_recursive off;
```

Create the file before starting the production stack:

```bash
cd /opt/rmbl-sensor-suite-demo
cp nginx/realip.prod.conf.example nginx/realip.prod.conf
chmod 0644 nginx/realip.prod.conf
sudoedit nginx/realip.prod.conf
```

The file is already gitignored. Do not commit it, do not use wildcards, and do not
copy placeholder example ranges into production. For temporary backups, keep them
outside the repository (for example root-only `/etc/rmbl-demo/`), not as untracked
files in the checkout.

**Path A — trust the immediate CloudFront VPC origin network only (not public
CloudFront ranges):**

CloudFront VPC origin traffic reaches the existing shared EC2 instance from a
service-managed ENI inside the host's existing subnet. Public ranges from
`ip-ranges.amazonaws.com` (`CLOUDFRONT` or `CLOUDFRONT_ORIGIN_FACING`) are **not**
the source of VPC origin traffic and must not be used here. On a shared subnet,
prefer the exact private IPv4 address(es) of the CloudFront VPC origin ENI(s)
rather than the entire subnet CIDR: other resources or VPN-routed peers in the
subnet should not be implicitly trusted.

1. In **CloudFront → VPC origins**, open the origin created for this demo and note
   its VPC and subnet(s).
2. In **EC2 → Network interfaces**, filter by the VPC/subnet and the CloudFront
   service-managed security group `CloudFront-VPCOrigins-Service-SG-...`; record
   the exact private IPv4 address(es) of the CloudFront VPC origin ENI(s).
3. Write entries for the verified ENI address(es), for example:

```nginx
# Replace with the verified CloudFront VPC origin ENI private IPv4 address(es).
# Do not use public CloudFront ranges here.
set_real_ip_from <VPC_ORIGIN_ENI_PRIVATE_IP>/32;
real_ip_header X-Forwarded-For;
real_ip_recursive off;
```

Using the whole subnet CIDR is acceptable only if the dedicated origin SG allows
the selected `<ORIGIN_PORT>` solely from CloudFront's service-managed SG **and**
the additive-SG check confirms no other attached SG exposes that port; it still
trusts more peers than exact ENI addresses. If the VPC origin is recreated or its
ENI changes, re-verify and update this file. Multiple ENIs require an entry for
each. Direct requests from other shared-host/VPN clients must not bypass CloudFront
or reduce per-viewer rate-limit accuracy.

**Path B — trust current public CloudFront origin-facing ranges only:**

For the public custom-origin fallback, the immediate peer is a CloudFront
origin-facing server on the internet. Build the list from AWS's current published
data (not from this document and not from private VPC ranges):

```bash
curl -fsS https://ip-ranges.amazonaws.com/ip-ranges.json -o /tmp/ip-ranges.json
python3 - <<'PY'
import json
with open('/tmp/ip-ranges.json', encoding='utf-8') as handle:
    data = json.load(handle)
for prefix in data.get('prefixes', []):
    if prefix.get('service') == 'CLOUDFRONT_ORIGIN_FACING':
        print(f"set_real_ip_from {prefix['ip_prefix']};")
PY
```

Copy the verified lines into `nginx/realip.prod.conf` along with
`real_ip_header X-Forwarded-For;` and `real_ip_recursive off;`. Do not use the
`CLOUDFRONT` edge-service list in place of `CLOUDFRONT_ORIGIN_FACING`; the managed
prefix list `com.amazonaws.global.cloudfront.origin-facing` is authoritative for
the security group. Re-check the published ranges before launch; remember Path B
still requires the unimplemented origin-secret Nginx change.

**Why this matters / how to verify viewer rate limiting is per viewer:**

Nginx uses `$remote_addr` for the shared per-viewer rate-limit bucket. With
`real_ip_header X-Forwarded-For; real_ip_recursive off;`, Nginx takes the rightmost
address appended by CloudFront only when the direct peer is in `set_real_ip_from`.
If the trust range is missing/wrong (for example public ranges used for Path A),
`$remote_addr` stays the CloudFront ENI/edge address and all viewers share one
bucket. If trust is too broad, clients could spoof the rightmost value.

Verify after deployment using **two different client networks** (for example Wi-Fi
and cellular) and normal, low-volume page loads only:

1. On each client, confirm its public IP independently (for example, from the
   client's permitted IP-echo page) without recording it in shared reports.
2. Load the dashboard once from each client.
3. On the host, inspect recent proxy access logs (`sudo docker compose -p
   "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --tail=50
   proxy`, plus the shared-host override if used) and confirm the `$remote_addr`
   values match the two client public IPs (redact IPs from any report; never paste
   raw viewer IPs into tickets).
4. If both show the same CloudFront private/edge address, fix
   `nginx/realip.prod.conf`; do not disable rate limiting. Do not trigger 429s on
   the live deployment; rate-limit behavior is verified locally.

Viewer IPs are present in proxy access logs (`log_format main`); keep logs
bounded/restricted and avoid exporting raw logs to reports.

### E.2 Environment variables and runtime configuration

Do not create a `.env` file for production. `compose.yaml` supplies the necessary
app environment; `compose.prod.yaml` adds `RMBL_PROXY_MODE=production`. Values that
matter operationally:

| Variable | Effective value / default | Notes |
| --- | --- | --- |
| `RMBL_HOST`, `RMBL_PORT` | `0.0.0.0`, `8000` | Container-internal only; never publish 8000 |
| `RMBL_ENVIRONMENT` | `prod` | S3 key prefix and API allowed environment |
| `RMBL_STATION` | `rut241-station-001` | Default station; API accepts either configured station |
| `RMBL_APP_RATE_LIMIT_ENABLED` | `0` in Compose | Nginx performs shared rate limiting; do not re-enable per-process limiting without measuring/proxy review |
| `RMBL_LOG_LEVEL` | `INFO` | Logs to stdout/stderr, rotated by Docker |
| `RMBL_REQUEST_DEADLINE_SECONDS` | default `25` | Bounds S3 retrieval only, not total post-processing time |
| `RMBL_UPSTREAM_OBJECT_TIMEOUT_SECONDS` | default `6` | Per-object S3 timeout |
| `RMBL_UPSTREAM_MAX_CONCURRENCY` | default `4` | Bounded worker pool per process |
| `RMBL_MAX_DAILY_OBJECT_BYTES` | provisional `5242880` (5 MiB) | Tune only after measuring representative files; record change |
| `RMBL_MAX_RANGE_FETCH_DAYS` | default/hard maximum `91` | Environment cannot raise above 91 |
| `RMBL_PROXY_MODE` | `production` via override | Enables Nginx startup guard; do not disable |
| Gunicorn timeout | `60` | `gunicorn.conf.py`; above observed worst-case request time 38.875 s |
| Nginx upstream timeout | `70` | `nginx/nginx.conf`; CloudFront target 80 s |

Do not increase ranges, remove proxy allowlist routes, change container resource
limits, or weaken rate limits as part of deployment without a separate approved
change and measurements. The app has no local CSV fallback and always reads S3.
The shared host must retain existing ingestion/WireGuard services and headroom; do
not alter shared host/container settings to accommodate this dashboard.

### E.3 Exact production Compose commands

Run from `/opt/rmbl-sensor-suite-demo`. Set the project name and, only if needed,
add the operator-local override file (B.4). All commands use the base plus
production override plus optional override; never use `compose.prod.yaml` alone,
and always pass `-p` so commands cannot target another Compose project.

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
# If shared-host override exists, append to every command:
#   -f /etc/rmbl-demo/compose.shared-host.yaml

# Start or reconcile (rebuild if source/Dockerfile changed; prefer prebuilt images)
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d --build

# Start without rebuilding (prebuilt/images present)
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d

# Status and health
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps

# Logs (bounded; avoid pasting raw viewer IPs into reports)
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --tail=100 app
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --tail=100 proxy
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs -f --since 10m proxy

# Inspect merged config and container health
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml config > /tmp/rmbl-compose.prod.rendered
sudo docker inspect --format '{{.Name}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}} OOM={{.State.OOMKilled}} Restarts={{.RestartCount}}' \
  "$(sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps -q app)" \
  "$(sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps -q proxy)"

# Restart an individual dashboard service (config/source unchanged)
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml restart proxy
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml restart app

# Recreate proxy after editing only the operator realip file
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d --force-recreate proxy

# Stop without deleting containers, or remove only this stack's containers/network
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml stop
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml down
```

Do not publish port `8000`; do not add `--remove-orphans` on the shared host; do not
run `down` without `-p "$RMBL_COMPOSE_PROJECT"`; do not use `docker system prune`,
`docker volume prune`, or restart Docker Engine. Never restart WireGuard, Telegraf,
InfluxDB, the private maintenance app, or another project's containers. After any
proxy restart, check `logs proxy` and `nginx -t`; the production guard must remain
enabled, and existing host services/WireGuard/ingestion must remain unchanged.

## F. CloudFront Configuration (AWS Console)

CloudFront is the only public HTTPS ingress. Use the **default CloudFront hostname
and default certificate**; leave **Alternate domain names (CNAMEs)** empty. No
Route 53 hosted zone, ACM certificate, purchased domain, WAF, or viewer
authentication is required. Do not modify unrelated distributions.

### F.1 Origin setup

**Path A — create the VPC origin first (existing shared instance)**

1. Open **CloudFront → VPC origins → Create VPC origin**.
2. Select the existing VPC (`<VPC_ID>`), the existing shared host's subnet per
   console options, and the **existing instance** `<EXISTING_EC2_INSTANCE_ID>`.
   Do not select/create a new instance or subnet. For an EC2 VPC origin, use the
   existing instance's **private IPv4 DNS name** (with `:<ORIGIN_PORT>` or the
   console port field when `<ORIGIN_PORT>` is not 80) when CloudFront asks for the
   origin domain. The instance must be running and `Active`.
3. Wait until the VPC origin status is **Deployed** (can take several minutes, up
   to 15 minutes). CloudFront creates the service-managed security group
   `CloudFront-VPCOrigins-Service-SG-...` and a service-managed ENI in the existing
   subnet; do not edit/delete the service-managed SG, do not create your own SG with
   that reserved name, and do not modify shared subnet/VPC resources.
4. Return to EC2 → the **dedicated `rmbl-demo-origin-sg`** attached to the existing
   host → add inbound TCP `<ORIGIN_PORT>` from that service-managed security group
   ID only. Do not remove rules from shared SGs; if existing attached SGs already
   allow `<ORIGIN_PORT>` broadly, stop and use the B.4 alternative port/decision.
   Never add public CIDRs or open 8000/8080/8081/22.
5. Create the distribution:
   - **Origin domain:** select the VPC origin resource (for EC2, paste the existing
     instance's private IPv4 DNS name, including `<ORIGIN_PORT>` if non-80, as
     directed). Verify CloudFront accepts the selected port.
   - **Origin name:** `rmbl-shared-ec2-origin`.
   - **Protocol:** **HTTP only**. There is intentionally no TLS listener in Nginx;
     CloudFront terminates viewer HTTPS.
   - **Origin path:** blank.
   - **Origin HTTP version:** HTTP/1.1 (matches Nginx/Gunicorn; HTTP/2 not needed over
     plain HTTP).
   - **Origin Shield:** off (avoid extra cost; not needed).
   - **Origin custom header:** none for Path A.

**Path B — custom origin on the existing shared host (blocked pending origin-secret change)**

- **Origin domain:** the existing shared EC2 host's public IPv4 DNS name (the host
  must already have a public IP/DNS; do not assign a new EIP or move it), including
  `:<ORIGIN_PORT>` if non-80. Verify CloudFront accepts the port.
- **Protocol:** **HTTP only** (current Nginx has no TLS listener).
- **Origin path:** blank; **Origin HTTP version:** HTTP/1.1; **Origin Shield:** off.
- **Origin custom header:** add `X-RMBL-Origin-Verify: <high-entropy-secret>` only
  after the authorized Nginx verification change exists; otherwise Path B would let
  anyone who can reach the public origin bypass CloudFront. Keep the value out of
  Git/logs/reports. Do not deploy Path B with the current repository.

### F.2 Origin timeouts and retry behavior

Configure the origin settings as follows (CloudFront console → Distribution →
Origins → Edit):

| Setting | Target value | Reason |
| --- | --- | --- |
| **Origin connection attempts** | **1** | Prevents repeated expensive origin requests/retries for GET/HEAD if a long request times out. |
| **Origin connection timeout** | 10 seconds (default; allowed 1–10) | Connect should be immediate on VPC origin/local network. |
| **Origin response timeout** | **80 seconds** | Above Nginx's 70 s upstream timeout and observed 38.875 s worst-case concurrent 90-day benchmark. CloudFront documents 1–120 s per origin; verify the console/account allows 80 s. |
| **Origin response completion timeout** | Leave **unset** (no maximum) | If set, it must be >= response timeout and becomes an absolute total cap including retries; a value below 80 s (or a low total with retries) could terminate a legitimate 90-day request. If governance requires it, set >= 80 s and document; prefer unset. |
| **Origin keep-alive timeout** | 5 seconds (default; allowed 1–300) | Must be shorter than Nginx `keepalive_timeout 30s` (5 s default is safe); do not raise above 30 s. |
| **Origin Shield** | Off | Do not add Origin Shield or extra origins/retries for this single-origin demo. |

If the console does not permit 80 s, stop and resolve with AWS Support/account
limits; do not silently lower the CloudFront timeout below the observed workload
without an approved change. CloudFront handles GET/HEAD response-timeout retries
according to Connection attempts; Nginx also has `proxy_next_upstream off` to avoid
its own retry multiplication.

Additional timeout context: `RMBL_REQUEST_DEADLINE_SECONDS=25` bounds S3 retrieval
only; post-processing can add several seconds (90-day measured 30.344 s sequential,
38.875 s for two concurrent requests). Gunicorn's 60 s worker timeout is below
Nginx's 70 s upstream timeout, and CloudFront's 80 s response timeout leaves a small
margin above Nginx. Queued requests behind two busy sync workers could approach
these limits; do not increase concurrency/load in production without measurements.

### F.3 Distribution and default cache behavior

Create distribution settings:

- **Comment:** `RMBL Sensor Suite public demo (temporary)`.
- **Default root object:** leave blank (Nginx `location = /` proxies `/`; the
  dashboard path is `/`; blank avoids CloudFront synthesizing unexpected requests
  and matches origin behavior).
- **Price class:** choose based on audience/cost (All is the default; verify
  CloudFront pricing). No WAF.
- **Security / TLS:** use the **default CloudFront certificate** and a modern
  minimum TLS policy (for example TLSv1.2_2021). No alternate domain/custom cert.
- **Viewer protocol policy:** **Redirect HTTP to HTTPS** (default behavior `*`).
- **Allowed HTTP methods:** **GET, HEAD** only. Do not enable POST/PUT/PATCH/DELETE/
  OPTIONS. (Through CloudFront, unsupported viewer methods may be rejected by
  CloudFront before reaching Nginx; Nginx also returns 405 locally.)
- **Cache key and origin requests** (default behavior `*`):
  - **Cache policy:** AWS managed **`CachingDisabled`** (Min/Default/Max TTL 0,
    no cache key items). This disables caching for both static and API routes and
    prevents CloudFront from caching origin 4xx/5xx error responses. Low traffic and
    immediate code updates make a single no-cache behavior appropriate.
  - **Origin request policy:** AWS managed **`AllViewerExceptHostHeader`** (or an
    equivalent custom policy) so **all query strings**, headers, and cookies are
    forwarded to the origin while CloudFront supplies the origin Host. This is what
    preserves `station`, `range`, `resolution` / `chartAverage`, `timezone` / `tz` /
    `utcOffset`, `start`, `end`, `_` cache-buster, and `environment`.
  - Do **not** select "None" for query strings or use a cache policy that drops
    query parameters. Do not add CloudFront Functions/URL rewrites that strip them.
  - **Response headers policy:** none (Nginx supplies `X-Content-Type-Options:
    nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and API `Cache-Control:
    no-store`; CloudFront passes them through). Do not add a policy that overwrites
    `Cache-Control` or removes `Retry-After`.
- **Compress objects automatically:** the `CachingDisabled` managed policy does not
  enable CloudFront-side compression. Nginx already gzips JSON/CSS/JS/SVG
  (`gzip_proxied any`), and CloudFront passes an origin response that carries
  `Content-Encoding: gzip` without double-compressing. Verify `Content-Encoding:
  gzip` through the distribution; if CloudFront strips it in the account, use a
  custom zero-TTL cache policy with all query strings and Gzip enabled (still no
  caching) or adjust per approved change. Do not disable origin gzip.
- **Error caching / custom error responses:** leave custom error responses/pages
  **empty** for all codes (especially 400, 404, 405, 429, 500, 504); do not create a
  custom error response, which would replace origin status/body/headers and
  introduce an error-caching TTL. AWS documents that with the `CachingDisabled`
  managed cache policy CloudFront does not cache origin error status codes or custom
  error pages; no separate global error-caching setting is required. This preserves
  JSON errors and `429` with `Retry-After` from Nginx; API responses retain
  `Cache-Control: no-store`. CloudFront may return its own 403 for methods it
  disallows or 504 for origin timeouts; document observed behavior rather than
  masking it.
- **Origin access:** S3 origin access control is not applicable (EC2/Nginx origin).

### F.4 Save, deploy, and verify

1. Choose **Create distribution** (or save changes). Wait until status is
   **Deployed**; CloudFront config changes can take minutes to propagate.
2. Record the assigned **Distribution domain name** (`<DISTRIBUTION_ID>.cloudfront.net`).
   No DNS configuration is needed.
3. From an outside network (not VPN), verify:
   - `http://<distribution>.cloudfront.net/` redirects to HTTPS.
   - `https://<distribution>.cloudfront.net/` serves the dashboard with a valid
     default certificate and no authentication prompt.
   - API query parameters survive the distribution (`range=6h` response metadata
     shows `range_preset=6h`; not a cached default).
   - `Cache-Control: no-store` is present on `/api/telemetry`.
   - The dedicated origin security group permits only `<ORIGIN_PORT>` from the
     appropriate CloudFront source (service-managed SG for Path A; origin-facing
     prefix list for Path B), and existing attached SGs do not broadly expose the
     port; shared SGs were not edited.
   - Existing shared-host services, listeners, WireGuard handshakes, and ingestion
     health remain unchanged from baseline.
4. Do not perform load testing against the live distribution; run the read-only
   smoke test (section K) and the browser acceptance steps (section I). Rate-limit
   and header-spoof tests stay local. Do not terminate/stop/reconfigure the shared
   host as part of CloudFront setup or verification.

## G. S3 Access

### G.1 Preserve existing approved access

`server.py` reads processed telemetry directly over HTTPS from the existing S3
REST endpoint using Python's `urllib` with no AWS credentials, SigV4, or SDK. The
existing bucket and policy are outside this task's scope. **Do not modify the
bucket policy, make the bucket public, or change object ACLs to fix deployment
access.** If anonymous reads are already approved and functional, preserve that
behavior.

Confirm before launch (read-only):

- The bucket named in `server.py` exists in the host's region and holds the expected
  processed objects under the `prod/...` key layout.
- Anonymous `s3:GetObject` is intentionally allowed only for approved public
  processed telemetry prefixes/objects; bucket listing is not public. Existing
  ingestion access and credentials are outside this dashboard's scope.
- Path A uses the shared host's existing S3 network path: an existing **S3 gateway
  endpoint** and route-table association (preferred) or existing host egress. Do
  **not** add or modify S3 gateway endpoints, route-table associations, or NAT for
  this dashboard; those could affect existing ingestion. If no existing path works,
  stop and resolve with the owner.
- Path B uses the existing public subnet's IGW egress or an existing gateway
  endpoint. Do not change shared networking, firewall, or ingestion IAM. S3
  requests and any EC2 internet transfer are billable; verify pricing.
- Do not change Telegraf/InfluxDB/ingestion configuration, containers, volumes,
  systemd units, IAM roles, S3 object layout, or upload processes for this demo.

### G.2 Verify from the application container (no secrets)

Use the read-only command in section D.10. It prints only UTC date, HTTP status,
and content length using the application's existing reader. No credentials or
sensitive configuration are printed or required. Expect HTTP 200 for at least
yesterday's object; a 403/404 indicates an access/path/network issue. Do not paste
bucket policies, request headers, or environment values into reports.

If the S3 endpoint is reachable but returns 403, check whether anonymous reads were
actually approved/functional. Do not "fix" it by enabling public access.

### G.3 Private signed reads are a separate prerequisite

If anonymous reads are not approved or not functional, the application requires a
separate implementation change that is **not part of this runbook and is not
implemented**:

- Add an AWS SDK (for example `boto3`) to `requirements.txt` and sign `GetObject`
  requests instead of public `urlopen` URLs.
- Add a least-privilege IAM role/instance profile granting `s3:GetObject` only on
  the required bucket/prefix (no `s3:ListBucket`, no `s3:*`, no static keys). On
  the shared host, do not broaden/replace the existing instance profile used by
  other services; use an approved separate role/profile or credential-delivery
  pattern with owner approval.
- Decide credential delivery to the container (instance profile/IMDSv2 or another
  approved pattern) and test network/IMDS access; avoid exposing instance
  credentials to arbitrary processes, especially other containers on the shared
  host. Do not add AWS credentials to the host or repository for the current
  anonymous-read deployment.
- Pin dependencies, update tests, and re-verify timeouts/size bounds and logs
  (never log presigned URLs or credentials).

Until that is implemented and reviewed, document signed reads as a blocker rather
than weakening S3 access controls. Never make private station data publicly
readable.

### G.4 Confirm direct object access cannot expose private data

Perform this as a **read-only policy review**, not by probing unknown/private keys:

1. Open the bucket's **Permissions** tab; inspect Block Public Access and the
   bucket policy. Confirm the public-read statement is scoped to the approved
   processed telemetry prefix(es)/objects and does not grant `s3:GetObject` on
   `arn:aws:s3:::<bucket>/*` if private prefixes coexist.
2. Confirm public `s3:ListBucket` is not granted; requesting the bare bucket URL
   should not list objects.
3. Confirm there is no public bucket website or unintended access point/CloudFront
   origin exposing other prefixes.
4. If the existing policy is broader than the intended public telemetry prefix,
   stop and report the risk to the data owner. Do not tighten or modify the policy
   in this task; that requires separate authorization and validation of all data
   consumers.

## H. Cost Considerations

No dollar estimates are given here because AWS prices and account-specific
allowances change. Use the official pricing pages and AWS Pricing Calculator before
approving spend:

- EC2 On-Demand pricing: <https://aws.amazon.com/ec2/pricing/on-demand/>
- EC2 data transfer: <https://aws.amazon.com/ec2/pricing/on-demand/#Data_Transfer>
- EBS pricing: <https://aws.amazon.com/ebs/pricing/>
- VPC pricing (NAT gateways, interface/gateway endpoints, public IPv4):
  <https://aws.amazon.com/vpc/pricing/>
- CloudFront pricing: <https://aws.amazon.com/cloudfront/pricing/>
- S3 pricing: <https://aws.amazon.com/s3/pricing/>
- AWS Pricing Calculator: <https://calculator.aws/>

| Resource | Billable? | Notes / trigger |
| --- | --- | --- |
| Shared EC2 compute | Pre-existing | The existing shared EC2 instance is already running for other Sensor Suite services; this deployment adds no dedicated instance and should not change EC2 compute cost unless the owner approves resizing. Resizing increases instance cost and requires stop/start with WireGuard/ingestion disruption. Do not stop/terminate the shared host for cost savings. |
| Shared EBS volumes / snapshots | Pre-existing | Existing EBS is already billed. The dashboard adds image/build cache and bounded Docker logs; monitor free space and avoid resizing/extra volumes unless necessary. Do not create snapshots or delete existing volumes as part of demo teardown. |
| Dedicated security group | Typically no direct charge; verify | A new demo-specific SG attached to the existing instance is not compute/storage, but confirm current VPC pricing/limits. Do not modify shared SGs. |
| Public IPv4 address | Pre-existing if already present | Do not assign a new public IPv4/EIP for this demo. Path A does not require one; Path B uses the existing shared host's public IPv4, whose charge already exists. Do not release existing shared EIP/public IP during teardown. |
| CloudFront requests and data transfer | Yes, incremental | Viewer HTTPS requests and data transfer out; CloudFront pricing tiers/regions/price class matter. |
| S3 requests and transfer | Yes, incremental | GET/HEAD requests from the dashboard; S3 request charges apply. S3 transfer via an existing gateway endpoint may avoid transfer charges; verify. Path B may incur EC2 internet egress to CloudFront as a separate charge. Do not change bucket policy/IAM. |
| CloudFront VPC origin ENI | Verify | VPC origin creates a service-managed ENI in the existing subnet; AWS documentation states no separate address charge per VPC origin, but verify current pricing. No new EC2/subnet/NAT. |
| NAT gateway / interface endpoints | Do not create | Do not add a NAT or interface endpoints solely for this demo. Existing shared NAT/endpoint usage still incurs pre-existing charges and must not be modified for this deployment. |
| S3 gateway endpoint | Existing, verify | Reuse existing endpoint/route association; do not add/reassociate for this dashboard. Confirm current VPC pricing before adding anything with approval. |
| Monitoring and logs | Some included, some billable | Existing shared-host monitoring may already incur costs; avoid enabling detailed monitoring or CloudWatch log shipping for this demo. Docker container logs stay on the shared EBS volume (10 MiB × 3 per service); CloudFront logs can bill if enabled. |
| AWS Budgets / alerts | Check current pricing | Scope alerts to new/incremental demo resources and project tags; configure before provisioning. Do not allocate shared-host pre-existing cost to this demo without owner agreement. |
| Snapshots, AMIs, key pairs, Elastic IPs | Do not create for demo | No AMI/key pair/EIP/snapshot should be created by this runbook. Resizing, if separately approved, may require owner-managed backup/snapshot; verify pricing. |

**Included allowances vs guaranteed free:** AWS accounts may have Free Tier,
credits, or promotional allowances, and some services include limited usage, but
these are eligibility-dependent and can change. They are **not** guaranteed free
services. Check the current official pricing pages and the account's Billing
console; do not assume this stack will cost $0.

**Budget/guardrails:** create an AWS Budget or cost alert scoped to incremental
resources and demo project tags (for example the dedicated SG, CloudFront
distribution/VPC origin, and S3 request usage) with email alerts well before
expected spend, and check **Billing → Cost Explorer** after launch and again after
teardown. Do not overwrite shared-host tags to attribute pre-existing EC2/EBS
costs; coordinate with the host owner. Confirm ownership for removing only the
demo's resources; never terminate the shared EC2 instance, delete its EBS volumes,
release its public IP/EIP, or remove shared endpoints/NAT/VPC resources.

## I. Deployment Verification

Do not declare success until the CloudFront HTTPS URL passes these checks. Perform
the browser checks from an outside network (not connected to the VPN), manually
and sequentially. Do not run automated load tests, concurrency tests, or rate-limit
loops against the live public deployment; rate-limit/abuse tests stay local.

### I.1 Read-only smoke test and header checks

Run the repository's smoke test from an operator workstation with Python 3
standard library only (no AWS credentials required). It sends exactly five GET
requests: `/`, `/app.js`, `/styles.css`, `/image.png`, and one short 6-hour
telemetry request.

```bash
python3 smoke_test_deployment.py https://<DISTRIBUTION_ID>.cloudfront.net
# Optional per-request timeout (default 45 seconds):
python3 smoke_test_deployment.py https://<DISTRIBUTION_ID>.cloudfront.net --timeout 60
```

Do not use loopback HTTP mode for AWS; HTTPS is enforced for non-loopback URLs.
The script exits 0 only when its checks pass; review any `[WARN]` lines. It does
not test rate limits, does not call `/api/windrose` or `/api/health`, and does not
retry.

Useful low-volume manual checks (one at a time, from a non-VPN client):

```bash
BASE="https://<DISTRIBUTION_ID>.cloudfront.net"

# Viewer HTTP -> HTTPS redirect
curl -sSI "http://${BASE#https://}/" | head -n 10

# Required headers and gzip (use --compressed to inspect JSON safely)
curl -sS -D - -o /dev/null -H 'Accept-Encoding: gzip' \
  "$BASE/api/telemetry?station=rut241-station-001&range=6h&resolution=raw&timezone=America%2FDenver&_=$(date +%s%3N)"
```

Confirm from the telemetry response headers:

- `HTTP/1.1 200 OK` or `HTTP/2 200` (CloudFront viewer HTTPS; HTTP version depends on client).
- `Content-Type: application/json; charset=utf-8`.
- `Cache-Control: no-store` and `Pragma: no-cache` preserved from the API.
- `Content-Encoding: gzip` when requesting gzip (Nginx/CloudFront compatibility).
- Security headers from Nginx: `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`.
- Query parameters preserved: `range=6h` returns `range_preset: "6h"` in JSON
  metadata; `station=rut241-station-002` returns billy barr metadata.

### I.2 Browser acceptance (outside VPN, manual, low volume)

Use DevTools → Network (disable cache once or use a fresh reload) and check each:

- [ ] **HTTPS dashboard availability outside VPN:** open the CloudFront default
      HTTPS URL with no authentication prompt; typing `http://` redirects to HTTPS;
      certificate is valid for `*.cloudfront.net`; no mixed-content failures.
- [ ] **Both station selections:** select **Research Meadow** and **billy barr** in
      the Station selector; each updates station label, cards/charts, Latest Event,
      and Latest Ingest. Both show real station data, not Unknown Station.
- [ ] **Wind speed units:** Wind Speed card/charts display **mph**; values are not
      converted to m/s or km/h. Wind rose bands are labeled in mph.
- [ ] **Wind direction orientation:** Wind Direction plot and wind rose use
      meteorological wind-from bearings, North at top and clockwise; 315° is NW,
      45° is NE. Compare one raw station sample with the chart/rose; do not change
      chart math.
- [ ] **America/Denver timestamps:** default Time Zone is **America/Denver**;
      displayed local dates/times show MDT/MST correctly (including DST if tested),
      while API timestamps remain UTC (`Z`). Explicit offset selector still works.
- [ ] **Latest ingest timestamp:** **Latest Ingest** is populated and plausible
      relative to Latest Event/current time; stale-source warnings appear if the
      daily file is older than the threshold. Source display uses safe day labels.
- [ ] **Automatic polling:** default interval is `5 Minutes`; **Next Poll** counts
      down; changing to `1 Minute` produces one automatic refresh after the
      interval; `Off` disables automatic refresh while manual **Refresh** still
      works; hiding the tab pauses automatic refresh and returning catches up if due.
      Automatic refresh is suspended for `30 Days`, `90 Days`, and `Custom Range`.
- [ ] **Historical range selection:** select `7 Days` and `30 Days` and confirm
      charts/cards update with the announced applied resolution; `90 Days` may be
      tested once sequentially (never concurrently) if desired—allow roughly
      30–45 seconds and stop if it times out; do not reduce available ranges as a
      workaround. No silent truncation: partial-data warnings must be visible if
      any daily file is unavailable.
- [ ] **30-day custom range limitation:** choose `Custom Range` and a start/end
      spanning 30 local calendar days inclusive: accepted; spanning 31 local
      calendar days or more (for example a 366-day selection): rejected with a clear
      error before telemetry retrieval. Do not test by editing API URLs beyond the
      UI; local tests cover the API guardrails.
- [ ] **One telemetry request per refresh:** in DevTools Network filter
      `api/telemetry`, each normal refresh/filter change produces one request (rapid
      superseded selections may show canceled requests); switching Weather/Full
      Suite tabs adds no telemetry request.
- [ ] **No automatic wind rose PNG request:** Network shows no `/api/windrose` and
      no wind-rose PNG request; only the logo `image.png` and client-side Plotly
      wind rose. `/api/windrose` should return `404` through CloudFront if checked
      once manually.
- [ ] **Gzip compression:** DevTools response headers or the `curl` check above show
      `Content-Encoding: gzip` for telemetry/JS/CSS; content renders normally (no
      decoding errors).
- [ ] **Error handling:** a malformed query or unsupported station from the browser/
      curl returns JSON `400`; unknown paths (`/server.py`, `/README.md`,
      `/api/health`, `/nginx.conf`) return `404`; source/documentation files are not
      exposed. Avoid triggering `429` on the live site; rate-limit behavior is
      verified locally (Task 5 tests).

### I.3 Container, origin, shared-host, and access verification (on host)

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
# Append -f /etc/rmbl-demo/compose.shared-host.yaml if the port override is used.

sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml exec -T proxy wget -qO- http://127.0.0.1:8081/healthz
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml exec -T proxy nginx -t
sudo docker stats --no-stream
sudo docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}\t{{.Ports}}'
sudo ss -ltnup | grep -E ':(80|443|8000|8080|8081|<ORIGIN_PORT>)\b' || true
command -v wg >/dev/null && sudo wg show
sudo docker inspect --format '{{.Name}} networks={{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}} memory={{.HostConfig.Memory}} nanocpus={{.HostConfig.NanoCpus}}' \
  "$(sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps -q app)" \
  "$(sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps -q proxy)"
```

- [ ] Both `app` and `proxy` are `Up` and `healthy`; no dashboard crash loop,
      restarts, or OOM.
- [ ] **Preservation check:** all pre-existing containers/services (Telegraf,
      InfluxDB, WireGuard, private maintenance app, shared proxies, ingestion) have
      the same status/health/restart counts and listeners as the C.2 baseline;
      WireGuard handshakes remain active; ingestion data remains current. No shared
      service was stopped, restarted, reconfigured, or removed.
- [ ] Proxy internal `/healthz` returns `ok`; app internal health returns JSON
      `status: ok`; `/api/health` through CloudFront returns `404`.
- [ ] Host publishes only the selected `<ORIGIN_BIND_ADDRESS>:<ORIGIN_PORT>` for
      this stack; port `8000` is not published or listening; container ports `8080`
      and `8081` are not host-published in production; port `80` is selected only
      if verified free, never stolen from an existing service.
- [ ] **Network isolation:** both dashboard containers are attached only to the
      project-scoped network (`${RMBL_COMPOSE_PROJECT}_default`); no `host` network
      and no shared WireGuard/ingestion/private-app network; no other containers
      attached to the dashboard network.
- [ ] **Resource limits enforced:** `app` 1.5 CPU / 2048 MiB and `proxy` 0.5 CPU /
      128 MiB remain set in `docker inspect`; existing workloads retain headroom;
      no host-wide OOM or CPU starvation.
- [ ] `nginx -t` succeeds and production realip guard is active (no warnings about
      missing/wildcard directives); `realip.prod.conf` trusts exact VPC origin ENI
      addresses where possible.
- [ ] **Origin access restrictions (Path A):** dedicated `rmbl-demo-origin-sg`
      ingress for `<ORIGIN_PORT>` allows only the CloudFront
      `CloudFront-VPCOrigins-Service-SG` ID; all existing attached SGs were checked
      and none allow `<ORIGIN_PORT>` from `0.0.0.0/0`, `::/0`, or other untrusted
      sources (SG rules are additive); no shared SG was edited. The existing
      instance's admin path is unchanged; port 8000 and an unrestricted SSH rule
      are absent. From outside, the origin port is not reachable except through
      CloudFront; do not test by scanning/disrupting shared services. VPC origin
      security group is intact.
- [ ] **Origin access restrictions (Path B):** dedicated SG ingress for
      `<ORIGIN_PORT>` allows only `com.amazonaws.global.cloudfront.origin-facing`;
      existing attached SGs do not expose that port broadly; a direct external
      request to the existing public IP/DNS on the origin port/8000 is blocked or
      rejected (no dashboard served); origin secret header is not present in
      Git/logs; Path B only if the required Nginx change was separately authorized
      and tested.
- [ ] **Viewer identity/rate limit keying:** from two different client networks,
      normal page loads produce distinct viewer `$remote_addr` entries in proxy
      logs (redact IPs); if they collapse to one CloudFront private/edge address,
      fix `nginx/realip.prod.conf`. Do not run live rate-limit tests.

### I.4 Error-handling checks without live load/rate testing

A few single requests are sufficient; do not loop or hammer the public endpoint:

```bash
BASE="https://<DISTRIBUTION_ID>.cloudfront.net"

# Malformed/unsupported query -> JSON 400, no S3 fetch (validation happens first)
curl -sS -D - -o /tmp/rmbl-bad.json "$BASE/api/telemetry?station=invalid&range=6h"

# Blocked routes -> 404; no source/docs/health
curl -sSI "$BASE/api/health"
curl -sSI "$BASE/server.py"
curl -sSI "$BASE/api/windrose"

# Unsupported method through the distribution (CloudFront may reject with 403;
# Nginx returns 405 locally). Do not treat a CloudFront method rejection as data.
curl -sS -X POST -D - -o /dev/null "$BASE/api/telemetry?station=rut241-station-001&range=6h"
```

Check that `400`/`404` bodies are JSON/controlled responses without tracebacks,
source paths, bucket URLs, or internal exception text. Keep `429`/`Retry-After`
tests local (the Compose proxy tests already verify per-viewer, aggregate,
concurrency, and Retry-After behavior); do not trigger rate limiting on the live
public URL.

### I.5 Production performance measurements (manual, sequential only)

Do not run automated load tests or concurrent 90-day requests against the live
deployment. On the shared host, measure only when existing ingestion/WireGuard
services have safe headroom and no other high-load job is running; stop immediately
if shared services degrade. After functional acceptance, measure a small set of
sequential requests from an outside client and record in the operator notes (not
in a public report):

- Dashboard `/` and static asset timing (first load with cold browser cache).
- One `6h`, one `24h`, one `7d`, and one `30d` telemetry request, one at a time.
- Optionally **one** `90d` request, manually, with no other request in flight;
  allow up to the chain limits (target CloudFront 80 s; observed benchmark 30.344 s
  sequential, 38.875 s for two concurrent). Stop if a 504/partial-data warning
  appears and report it rather than retrying in a loop.
- Observe host `docker stats --no-stream`, existing-service health/restart counts,
  WireGuard handshakes, and container restart/OOM counters after the run; the
  benchmark baseline is 663.6 MiB peak app memory for one 90-day request and
  1,270.6 MiB for two concurrent 90-day requests, within the 2048 MiB container
  limit. Do not consume headroom needed by Telegraf/InfluxDB/WireGuard/ingestion.

Example single measurement (repeat manually per range; never in parallel):

```bash
curl -sS -o /dev/null -w '6h status=%{http_code} total=%{time_total}s size=%{size_download}\n' \
  -H 'Accept-Encoding: gzip' \
  "$BASE/api/telemetry?station=rut241-station-001&range=6h&resolution=raw&timezone=America%2FDenver&_=$(date +%s%3N)"
# Repeat separately for 24h, 7d, 30d; 90d only once if needed.
```

Record any deviation: timeouts, 5xx, partial-data warnings, OOM/restarts, CPU
throttling, memory near 2048 MiB, impact on existing services, or host resource
pressure should be reported as deployment risk, not hidden by increasing limits,
ranges, or resizing/rebooting the shared host.

## J. Maintenance and Rollback

All commands run from `/opt/rmbl-sensor-suite-demo` on the **existing shared EC2
host**. Set `export RMBL_COMPOSE_PROJECT="<COMPOSE_PROJECT_NAME>"` and append the
operator-local `-f /etc/rmbl-demo/compose.shared-host.yaml` override to every
command when used (B.4/B.5). Keep the operator worksheet with the currently deployed
SHA, rollback image tags, port plan, and distribution/VPC origin IDs. Never edit
tracked files directly on the host; make changes in a reviewed commit and deploy
that SHA. Maintenance below applies **only** to the dashboard project: never
restart Docker Engine, WireGuard, Telegraf, InfluxDB, private maintenance
containers, shared proxies, or other projects; never reboot the host; never edit
shared firewall/routes/systemd/WireGuard/ingestion config.

### J.1 Deploy a new approved commit

1. Record the current known-good SHA and tag its images as rollback points (section
   D.8), verifying the tags belong to this dashboard.
2. Fetch and check out the new approved commit (detached), verify the SHA, clean
   tracked tree, and LF/integrity checks from section D.7.
3. Review `git diff --stat <OLD_SHA> <NEW_SHA>` and any configuration changes before
   building. If `compose.yaml`, `compose.prod.yaml`, `gunicorn.conf.py`, Dockerfiles,
   or `nginx/` changed, inspect the rendered Compose config and Nginx config.
4. Build and reconcile only this project (set `RMBL_COMPOSE_PROJECT`; append the
   shared-host override if used):

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml build
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps
```

5. Verify dashboard containers are healthy, logs are clean, production guard is
   intact, host port/network/limits are unchanged, and existing shared services,
   WireGuard handshakes, and ingestion are unchanged from baseline. Run the
   read-only smoke test plus a brief browser check. Do not run load tests against
   live. Keep rollback image tags until the new version is accepted.

### J.2 Roll back to a previous known-good commit

Preferred (rebuild from the previous approved commit):

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
git checkout --detach "<PREVIOUS_KNOWN_GOOD_SHA>"
test "$(git rev-parse HEAD)" = "<PREVIOUS_KNOWN_GOOD_SHA>"
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml build
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps
```

Fast rollback to saved local images (useful if the previous base image/build is
unavailable; requires the rollback tags recorded before the upgrade):

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
git checkout --detach "<PREVIOUS_KNOWN_GOOD_SHA>"
sudo docker image tag "sensor-suite-live-data-demo-app:rollback-<SHORT_SHA>" \
  sensor-suite-live-data-demo-app:local
sudo docker image tag "sensor-suite-live-data-demo-proxy:rollback-<SHORT_SHA>" \
  sensor-suite-live-data-demo-proxy:local
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d --no-build --force-recreate
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps
```

Apply the shared-host `-f /etc/rmbl-demo/compose.shared-host.yaml` override to
these commands when used. Roll back only dashboard containers/images; do not stop
or roll back shared ingestion/WireGuard services.

CloudFront uses `CachingDisabled`, so no invalidation is normally needed after a
code rollback; static asset query strings (`?v=...`) also change with frontend
updates. If a rollback fails due to a bad `nginx/realip.prod.conf`, restore the
previous operator file from its root-only backup, recreate the proxy, and check
logs; do not disable the startup guard.

### J.3 Inspect dashboard logs and health

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
# Append -f /etc/rmbl-demo/compose.shared-host.yaml when the port override is used.
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --tail=200 app
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --tail=200 proxy
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --since 15m proxy | tail -n 100
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps
sudo docker inspect --format '{{.Name}} status={{.State.Status}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} oom={{.State.OOMKilled}} restart={{.RestartCount}}' \
  "$(sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps -q app)" \
  "$(sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps -q proxy)"
```

Docker rotates container logs at 10 MiB × 3 files per service. Nginx access logs
include viewer IPs (`$remote_addr`); redact them in reports. App logs contain
station/day fetch failure summaries but not tracebacks in public responses; never
paste raw environment dumps or credentials into tickets. Do not inspect/restart or
change logging of other projects' containers on the shared host.

### J.4 Check memory, CPU, shared-host, WireGuard, and ingestion health

```bash
sudo docker stats --no-stream
free -h
df -h /; df -h /var/lib/docker 2>/dev/null || true
uptime
sudo docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.RestartCount}}'
sudo systemctl status docker --no-pager
command -v wg >/dev/null && sudo wg show
sudo journalctl -k -n 200 --no-pager | grep -iE 'oom|killed process' || true
```

Container limits are `app` 1.5 CPU / 2048 MiB and `proxy` 0.5 CPU / 128 MiB and
must remain unchanged. Peak benchmark memory was 663.6 MiB for one 90-day request
and 1,270.6 MiB for two concurrent 90-day requests. On the shared host, compare
against the C.2 baseline: any OOM, dashboard restart, throttling, memory near the
limit, WireGuard handshake loss, ingestion lag, existing-container restart, or
host resource pressure is a risk finding. Do not increase limits/ranges, stop
shared services, prune shared images/volumes, restart Docker, or resize/reboot the
host without owner approval and new measurements. If using a burstable instance
type, monitor CPU credit balance and avoid sustained high concurrency. Resizing is
only considered under C.5 with explicit owner approval and a maintenance window.

### J.5 Restart only dashboard services

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
# Append -f /etc/rmbl-demo/compose.shared-host.yaml when the port override is used.
# Individual dashboard service restart (no config change)
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml restart app
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml restart proxy

# Recreate a dashboard service after configuration/image changes
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d --force-recreate proxy
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d --force-recreate app
```

After restarting proxy, verify `nginx -t` and proxy health; after restarting app,
verify container health (Gunicorn readiness takes a few seconds). Do not restart
both during a long in-flight 90-day request if it can be avoided; stop/restart
drops in-flight requests. Never restart Docker Engine, WireGuard, Telegraf,
InfluxDB, the private maintenance app, shared proxies, or another project's
containers; check existing services remain healthy after restarting the dashboard.

### J.6 Recover after an owner-approved shared-host reboot

Do **not** initiate a reboot on the shared host; a reboot interrupts WireGuard and
ingestion and requires owner approval plus a maintenance window. If the host is
rebooted by its owner, reconnect through the approved admin path and verify shared
services first:

```bash
timedatectl status
sudo systemctl is-active docker
command -v wg >/dev/null && sudo wg show
sudo docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.RestartCount}}'
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml ps
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --tail=50 app
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml logs --tail=50 proxy
```

Verify WireGuard handshakes and existing ingestion/Telegraf/InfluxDB/private
services are healthy before starting the dashboard. Do not restart Docker Engine
to recover a single project; that would disrupt all containers. If dashboard
containers are not running (for example they were explicitly stopped before the
reboot, which `unless-stopped` does not restart), start only this project with
`sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d`
(plus the shared-host override if used). Confirm mount `nginx/realip.prod.conf`
still exists, the selected origin port is still binding, S3 connectivity still
works (section D.10), and the CloudFront HTTPS URL/smoke test passes. Check for
OOM, disk-full, or certificate/time issues if startup fails; do not reboot again
or resize without owner approval.

### J.7 Update configuration safely

- **Operator-only proxy trust file:** edit `nginx/realip.prod.conf` (source CIDRs
  only; never wildcards), keep a root-only backup outside the repo, validate with
  `sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml up -d --force-recreate proxy`
  (plus the shared-host override if used), check logs/`nginx -t`, and re-verify
  viewer IPs from two client networks. Do not commit the file. Do not edit shared
  network/firewall/WireGuard settings.
- **Operator-local port override:** keep `/etc/rmbl-demo/compose.shared-host.yaml`
  root-owned outside the repo; update only for an approved port/bind change, verify
  free port/additive-SG rule/CloudFront port support, recreate only proxy with the
  project flag, and check existing services remain healthy. Do not edit tracked
  `compose.prod.yaml` on the host.
- **Application/Compose/proxy code or environment:** make the change in a reviewed
  commit, deploy the approved SHA using J.1, and verify with J.3/I. If a change
  requires new ports, ranges, memory, timeout, or rate-limit behavior, obtain
  authorization and re-measure first. Never change shared host firewall/routes/
  systemd/WireGuard/ingestion config or restart Docker/reboot to apply dashboard
  changes.
- **CloudFront:** edit the demo distribution only for approved changes; keep
  CachingDisabled, query forwarding, 429 preservation, and origin timeout settings.
  Save and wait for Deployed, then re-run smoke/header checks. Do not modify
  unrelated distributions or shared policies.
- **S3/IAM/network/shared services:** do not alter shared bucket policies,
  ingestion IAM, route tables, S3 endpoints, NAT, security groups, Telegraf/InfluxDB
  configs, or WireGuard as part of routine maintenance; these require separate
  owner authorization. Never terminate or resize the shared EC2 host as routine
  maintenance; resizing only under C.5 with approval.

### J.8 Remove only demo resources and stop incremental charges (keep the shared host)

Tear down only resources created for this demo. **Never terminate, stop, reboot, or
resize the existing shared EC2 instance; never delete its EBS volumes/snapshots,
release its public IP/EIP, or remove shared VPCs, subnets, route tables, S3
endpoints, NAT/interface endpoints, shared security groups, WireGuard/Telegraf/
InfluxDB/private maintenance services, or the S3 bucket/telemetry objects.** Do not
run `docker system prune`, `docker volume prune`, or Docker daemon restarts. Confirm
teardown ownership and record resource IDs before deleting anything.

**1. Remove the demo CloudFront front door:**

1. In **CloudFront → Distributions**, select only the demo distribution →
   **Disable**. Wait until status is Deployed/disabled; propagation can take minutes.
2. Delete the demo distribution. If it uses a VPC origin, disassociate/delete only
   that demo VPC origin after it is no longer used by any distribution.
3. In **CloudFront → VPC origins**, delete the demo VPC origin if it was created
   for this stack. Confirm CloudFront removes its service-managed ENI/security
   group only for this origin; delete any CloudFront-created demo remnants only
   after verifying they are not attached to another origin. Do not delete shared
   distributions/origins or service-managed resources used by other workloads.
4. No Route 53 record exists to delete (default CloudFront hostname only). If an
   optional alternate domain/ACM certificate was added (out of scope), remove those
   separately. Do not remove shared certificates/DNS records.

**2. Stop and remove only demo containers/images on the shared host:**

```bash
cd /opt/rmbl-sensor-suite-demo
export RMBL_COMPOSE_PROJECT="sensor-suite-live-data-demo"  # or unique preflight name
# Append -f /etc/rmbl-demo/compose.shared-host.yaml if the port override was used.
sudo docker compose -p "$RMBL_COMPOSE_PROJECT" -f compose.yaml -f compose.prod.yaml down
sudo docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}\t{{.Ports}}'
sudo docker image ls
```

`down` removes only this project's containers and project-scoped network; never use
`--remove-orphans`, never stop/remove other projects' containers, and verify
pre-existing services, WireGuard, and ingestion remain healthy. Remove only the
demo images and rollback tags after confirming they belong to this dashboard and
are not used by another project:

```bash
sudo docker image rm sensor-suite-live-data-demo-app:local \
  sensor-suite-live-data-demo-proxy:local || true
sudo docker image ls --format '{{.Repository}}:{{.Tag}}' \
  | grep -E '^sensor-suite-live-data-demo-(app|proxy):rollback-' \
  | xargs -r sudo docker image rm || true
```

Do not run `docker system prune`, `docker volume prune`, `docker image prune -a`,
remove base layers/cache used by others, or restart Docker Engine. Leave shared
volumes/images untouched.

**3. Remove only demo host files/secret artifacts:**

```bash
# Only after dashboard containers are down and any needed files are backed up.
# Confirm this path is the dashboard checkout, not a shared project directory.
sudo rm -rf /opt/rmbl-sensor-suite-demo
# If created for this demo, remove the operator-local port override:
# sudo rm -f /etc/rmbl-demo/compose.shared-host.yaml
# Remove any root-only backups/temporary transfer bundles created for the demo.
# Remove demo deploy key/agent material; revoke the key at the source.
```

Ensure `nginx/realip.prod.conf` and any Path B secret/header material (if ever
authorized) are removed; they were never committed. Do not remove `/etc/rmbl-demo`
or other files if shared with other projects; remove only demo-specific files.

**4. Remove only demo AWS/network/security resources; keep the shared host:**

1. **Do not terminate/stop/start/reboot/resize the shared EC2 instance and do not
   delete its EBS volumes/snapshots.** The instance, its EBS, security groups,
   instance profile, public IP/EIP, and existing tags belong to the shared host.
   Verify the instance remains running and existing services remain healthy.
2. From the existing instance, **detach only `rmbl-demo-origin-sg`** (if attached
   for this demo and approved), then delete only that demo SG if it is no longer
   associated with any resource. Do not edit, detach, or delete any pre-existing
   shared SG; do not delete CloudFront-managed SGs until the demo VPC origin is
   gone and they are confirmed unused by other origins.
3. If Path B is ever implemented, do not release the existing shared host's public
   IPv4/EIP; it pre-exists. Remove only any demo-created EIP/prefix resources if
   ownership is confirmed (none are created by this runbook).
4. Do not create/delete demo NAT gateways, interface endpoints, S3 gateway
   endpoints, route-table associations, or VPC resources; this runbook uses existing
   shared paths. Keep shared endpoints/NAT/VPC/subnets/route tables untouched.
5. Do not delete the existing instance profile/IAM role, key pairs, or shared
   CloudWatch resources. Remove only demo-specific CloudFront resources and the
   dedicated demo SG; remove a demo-specific budget/alarm only if it was created
   solely for this demo and ownership is confirmed. Never remove ingestion IAM or
   S3 policies.

**5. Verify incremental charges stopped and shared services are intact:**

- Check **Billing → Cost Explorer** filtered by incremental demo resources/tags
  and by service (CloudFront, S3 requests, any demo-created resources) over the
  next billing period; billing can lag hours. Confirm the demo CloudFront
  distribution/VPC origin and dedicated demo SG are removed and no demo-created
  NAT/endpoint/EIP remains.
- The shared EC2 instance, EBS, public IPv4 (if present), and any existing shared
  NAT/endpoints continue their pre-existing charges; that is expected and they must
  remain running for other Sensor Suite services. S3 request charges from the
  dashboard cease, while existing S3 storage and ingestion costs continue.
- Verify existing containers/services, WireGuard handshakes, and ingestion are
  healthy and unchanged after teardown; record teardown completion and all retained
  shared resources in the operator worksheet.

## K. Deployment Smoke Test

`smoke_test_deployment.py` is a read-only, low-volume, Python-standard-library
script for the operator-supplied dashboard URL. It:

- accepts `https://<distribution>.cloudfront.net` (loopback `http://` is allowed
  only for deterministic local fixture testing; non-loopback HTTP is rejected);
- makes at most five normal GET requests: `/`, `/app.js`, `/styles.css`,
  `/image.png`, and one short-range request to
  `/api/telemetry?station=rut241-station-001&range=6h&resolution=raw&timezone=America/Denver&_=...`;
- checks dashboard HTML/asset references, static asset status/types/PNG signature,
  telemetry JSON structure, both station metadata entries, UTC timestamp validity,
  row/window consistency, API `Cache-Control: no-store`, absence of exception text
  in normal responses, and reports warnings/source mode;
- does not use AWS credentials, does not call `/api/windrose` or `/api/health`,
  does not probe unpublished routes, does not modify state, does not retry, and
  does not run load tests.

```bash
python3 smoke_test_deployment.py https://<DISTRIBUTION_ID>.cloudfront.net
```

Exit code `0` means no failed checks (review warnings); nonzero means stop and
diagnose. In this preparation task the script was only tested against deterministic
local fixtures (pass fixture exited 0; an invalid-timestamp fixture exited 1); it
was **not** executed against a live AWS URL. Do not claim deployment success until
the HTTPS URL passes this script and the manual acceptance checks.

## L. Known Incompatibilities, Gaps, and Decisions

Documented here rather than silently changing existing configuration/runtime code:

1. **Docker Compose version documentation mismatch (not modified):** `README.md` and
   the comment in `compose.prod.yaml` state v2.24.0+ is required. `!override`
   support entered through `compose-go` v2.0.0-rc.3 and was first shipped in Docker
   Compose **v2.24.4**. Use v2.24.4+ and treat the older claim as stale; updating
   those existing files requires authorization under this task's scope.
2. **Path B custom-origin fallback is not deployable as-is:** the current Nginx
   config has no origin-secret header check, and `compose.prod.yaml` mounts only
   `realip.prod.conf`. Path B requires the authorization-gated changes in section B
   (operator-supplied secret, Nginx guard, startup check, tests). Do not deploy Path
   B without that separate change.
3. **Anonymous S3 reads assumed:** the app uses existing public `urllib` reads and
   does not implement signed SDK reads or IAM credential delivery. If anonymous
   reads are not approved/functional, signed reads are a separate prerequisite
   (section G); never make private data public to compensate.
4. **No new NAT gateway or shared-network changes:** shared-host Path A
   installation/image/Git/admin depends on the host's existing egress, prebuilt
   images/offline bundle, existing S3 gateway endpoint, and existing admin path. If
   those are unavailable, Path A is blocked without owner/new-infrastructure
   approval; do not create a NAT, edit firewall/routes, reassociate shared route
   tables, or change ingestion endpoints solely for this demo.
5. **Timeout-chain / concurrency risk:** Gunicorn has only 2 sync workers, Nginx
   allows 8 aggregate telemetry connections (4 per viewer), and CloudFront target
   response timeout is 80 s. The measured two concurrent 90-day requests completed
   in 38.875 s (within limits), but additional queued long requests could approach
   Gunicorn 60 s / Nginx 70 s / CloudFront 80 s. Keep public traffic low-volume, do
   not load test live, and re-measure before increasing limits/concurrency. The
   application's 25 s retrieval deadline bounds S3 retrieval, not total request
   time. On the shared host, queued/long requests also compete with ingestion and
   other services for CPU/RAM; retain resource limits.
6. **Origin trust network must be verified, not guessed:** Path A trusts private
   VPC origin ENI addresses (preferred on a shared subnet) and Path B trusts
   `CLOUDFRONT_ORIGIN_FACING` public ranges. Wrong ranges collapse viewer rate-limit
   buckets or allow spoofing. `nginx/realip.prod.conf` must be created on the host
   and verified with two client networks; do not commit it.
7. **No deployment performed:** no AWS resources were provisioned or modified, no
   dedicated/shared EC2 host was launched/resized/rebooted, no URL was tested, and
   the benchmark numbers are from the earlier local containerized benchmark
   (synthetic one-minute telemetry, 100 ms upstream latency). Treat live
   performance/timeout behavior as unverified until the HTTPS URL passes acceptance.
8. **Documentation-only benchmark note:** the repository README contains an older
   benchmark line (27.3 s / 785 MB) while the task-provided container benchmark is
   30.344 s / 663.6 MiB for 90 days; this runbook uses the task-provided results
   and leaves accepted README content unchanged.
9. **Shared-host port 80 is not assumed (checked-in config unchanged):**
   `compose.prod.yaml` still hardcodes `80:8080`. The runbook inspects listeners and
   uses an approved operator-local Compose override outside the repository for a
   verified free `<ORIGIN_PORT>`/bind address when port 80 is occupied. CloudFront
   origin port support and additive SG exposure must be verified; if unsupported,
   deployment is blocked rather than stopping an existing service or changing
   shared infrastructure. No repository config was changed for this.
10. **Shared-host Compose project/network isolation:** `compose.yaml` fixes the
    default project name `sensor-suite-live-data-demo` and Compose creates a
    project-scoped default bridge network. Preflight must check for project,
    network, container, and image-tag collisions; use a unique
    `RMBL_COMPOSE_PROJECT` with `-p` on every command if needed. Do not use host
    networking or attach the dashboard to WireGuard/ingestion/private-app/shared
    networks; future services must not join this dashboard network. No shared
    network/project cleanup or daemon restart is authorized.
11. **Additive security groups on the shared host:** attaching
    `rmbl-demo-origin-sg` does not override existing attached SG rules. If any
    existing SG already exposes `<ORIGIN_PORT>` broadly, choose a different free
    port or stop for architecture review; never edit/detach shared SGs or UDP/port
    rules needed by WireGuard/ingestion.
12. **Shared-host resizing/reboot/Docker restart are not default steps:**
    resizing/evaluating requires stop/start (interrupts WireGuard/ingestion), owner
    approval, maintenance window, and measured insufficient headroom (C.5). Do not
    provision a dedicated instance; do not restart Docker Engine or reboot the host
    to apply dashboard changes. C.2/C.6 and I.3 verify existing services remain
    unchanged.
13. **Existing host OS/runtime is verified, not reimaged:** host commands assume an
    Ubuntu/Debian-family x86_64 host with supported Docker Engine and Compose
    >= 2.24.4. If the shared host differs or Docker needs installation/upgrade,
    stop and coordinate with the owner; the runbook does not reimage, upgrade, or
    restart shared infrastructure as a side effect.
14. **Future architecture not implemented:** Telegraf, InfluxDB, WireGuard, and the
    private station maintenance application are existing/future host workloads to
    preserve, not components deployed or reconfigured by this runbook. This task
    deploys only the isolated public dashboard and does not change ingestion,
    station maintenance, VPN, or shared-host service architecture.

## Final Checklist — What Still Requires AWS Access

Everything below must be completed by an operator with AWS console and shared-host
access; none of it was performed or verified in this task. The deployment target is
the existing shared EC2 instance; do not launch a dedicated instance.

- [ ] Verify account/region (`us-west-2`), the existing shared EC2 instance and
      owner, its current VPC/subnet/IGW/free IPv4 for the CloudFront VPC origin ENI,
      and existing admin/egress/S3 path. Do not stop/start/resize/replace/reimage or
      terminate the host.
- [ ] Inspect and record baseline CPU/RAM/disk/load, listeners, Docker Engine and
      Compose >= 2.24.4, Compose projects/networks/image tags, existing
      Telegraf/InfluxDB/WireGuard/private-app/ingestion services, and headroom;
      confirm no project/network collision and retain resource limits. If headroom
      is insufficient, stop or follow C.5 with owner approval instead of resizing by
      default.
- [ ] Verify the origin port plan: do not assume port 80 is free; select a free
      `<ORIGIN_PORT>`/bind address, create the approved operator-local override
      outside the repo if needed, and verify CloudFront accepts the origin port.
      Never stop/rebind an existing listener or edit shared networking/firewall.
- [ ] Decide and record Path A (recommended) or Path B (requires separate Nginx
      origin-secret approval).
- [ ] Create `rmbl-demo-origin-sg` and attach it to the existing shared instance
      only with approval; perform the additive-SG check against all existing
      attached SGs and ensure `<ORIGIN_PORT>` is not broadly exposed. Do not edit
      shared SGs; no public 8000/8080/8081 or unrestricted SSH.
- [ ] Create the CloudFront VPC origin (Path A) targeting the existing instance
      and its current subnet; add the service-managed SG as the only source for
      `<ORIGIN_PORT>` in the dedicated SG; create the CloudFront distribution with
      default hostname/certificate, HTTPS redirect, GET/HEAD, CachingDisabled,
      AllViewerExceptHostHeader, 80 s response timeout, 1 connection attempt, no
      custom error caching, and selected origin port.
- [ ] Create `nginx/realip.prod.conf` on the host from verified CloudFront VPC
      origin ENI addresses (Path A, preferred on a shared subnet) or
      `CLOUDFRONT_ORIGIN_FACING` ranges (Path B), then start the production Compose
      stack with `-p "$RMBL_COMPOSE_PROJECT"`, Compose >= 2.24.4, the optional
      shared-host override, and retained limits.
- [ ] Verify S3 access from the app container, origin port restrictions, dashboard
      network isolation, container health/limits, viewer rate-limit keying, no
      direct origin exposure, and that existing services/listeners, WireGuard
      handshakes, and ingestion are unchanged from baseline.
- [ ] Run `smoke_test_deployment.py https://<distribution>.cloudfront.net` and the
      outside-VPN browser/acceptance checks; perform only manual sequential
      performance measurements when shared services have headroom (no automated
      live load tests).
- [ ] Configure incremental budget alerts and, when the temporary demo ends,
      remove only demo CloudFront/VPC-origin/SG/containers/files; never terminate
      the shared EC2 host or change shared S3/VPC/endpoint/ingestion/WireGuard
      infrastructure. Verify shared services remain healthy and incremental charges
      stopped.

Do not claim the deployment is complete until the HTTPS URL actually passes these
checks.

