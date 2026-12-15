# AWS Deployment Runbook — RMBL Sensor Suite Public Dashboard

Temporary public weather dashboard deployment. This document supersedes earlier
preparation-only guidance that assumed a shared EC2 host or a CloudFront VPC origin.

Public dashboard: <https://d61651vwuxfnh.cloudfront.net>

## Deployment Configuration

Recorded deployment configuration. Confirm account-specific AWS console settings
(security group rule, distribution, prefix list, budget alerts) with the account
owner; nothing here asserts they were re-verified.

| Item | Value |
| --- | --- |
| AWS account / region | Existing organizational AWS account, `us-west-2` |
| EC2 host | Dedicated `t3.small` instance |
| OS / architecture | Ubuntu Server 24.04 LTS x86_64 |
| Storage | 30 GiB gp3 root volume plus 2 GiB swap |
| Network | Default VPC, public subnet, Elastic IP |
| Front door | CloudFront distribution `d61651vwuxfnh.cloudfront.net`, default certificate, viewer HTTPS with HTTP-to-HTTPS redirect |
| Origin | CloudFront public custom origin using the EC2 public DNS over HTTP port 80 |
| Origin ingress | Origin security group allows TCP 80 only from the AWS-managed prefix list `com.amazonaws.global.cloudfront.origin-facing` |
| Origin verification | CloudFront origin custom header `X-RMBL-Origin-Verify`; Nginx returns `403` unless the exact value matches and strips the header before proxying to Gunicorn |
| Client address | Production real-IP config trusting `CLOUDFRONT_ORIGIN_FACING` ranges with `real_ip_header X-Forwarded-For;` and `real_ip_recursive off;` |
| Rate limiting | Nginx shared limits on `/api/telemetry`: 60 req/min per viewer (burst 10, 4 concurrent), 5 req/s aggregate (burst 10, 8 concurrent), JSON `429` with `Retry-After: 10`; app limiter disabled |
| App runtime | Gunicorn one sync worker, one thread, 60 s timeout (small-instance profile) |
| Compose | `-f compose.yaml -f compose.prod.yaml -f compose.small.yaml` in that order, project name `rmbl-dashboard` |
| Compose version | Docker Compose v2.24.4 or newer (`!override`) |

CloudFront-to-origin is plain HTTP port 80; TLS terminates only at CloudFront.
Do not expose ports 80, 8000, 8080, or 8081 publicly, and do not open SSH broadly.

## Host Layout

```text
/opt/rmbl/sensor-suite-dashboard/
  releases/<commit>/        extracted git archive for one approved commit
  config/                   operator-managed production config (outside releases)
```

Operator-managed files are never in Git and must be preserved between releases:

- `config/realip.prod.conf`
- `config/origin-verify.prod.secret` (64 hex characters; never commit, log, or paste it)

Each release needs copies in its own `nginx/` directory because Compose mounts
`./nginx/...` relative to the release directory.

## Release Deployment

From a workstation with the approved clone:

```bash
COMMIT=<approved-commit-sha>
git archive --format=tar.gz -o rmbl-dashboard-${COMMIT}.tar.gz ${COMMIT}
scp rmbl-dashboard-${COMMIT}.tar.gz <admin-user>@<ec2-public-dns>:/tmp/
```

On the host:

```bash
REL=/opt/rmbl/sensor-suite-dashboard/releases/${COMMIT}
sudo install -d "$REL"
sudo tar -xzf /tmp/rmbl-dashboard-${COMMIT}.tar.gz -C "$REL"
sudo install -m 0644 /opt/rmbl/sensor-suite-dashboard/config/realip.prod.conf "$REL/nginx/realip.prod.conf"
sudo install -m 0600 /opt/rmbl/sensor-suite-dashboard/config/origin-verify.prod.secret "$REL/nginx/origin-verify.prod.secret"
cd "$REL"
sudo docker compose -p rmbl-dashboard -f compose.yaml -f compose.prod.yaml -f compose.small.yaml up -d --build
sudo docker compose -p rmbl-dashboard -f compose.yaml -f compose.prod.yaml -f compose.small.yaml ps
```

Startup guards fail closed: the proxy exits if `realip.prod.conf` has no
`set_real_ip_from` entry, uses `0.0.0.0/0` or `::/0`, or misses the required
directives; it also exits if the origin-verify secret is missing, empty, a
placeholder, or not exactly 64 hex characters. Keep the CloudFront origin custom
header `X-RMBL-Origin-Verify` set to the same secret value.

Verify after deployment:

```bash
python3 smoke_test_deployment.py https://d61651vwuxfnh.cloudfront.net
```

Check that `http://d61651vwuxfnh.cloudfront.net/` redirects to HTTPS, `/api/telemetry`
returns `Cache-Control: no-store`, and `/api/health` and `/api/windrose` return `404`.

## Rollback

Releases live in separate directories, so rollback starts the previous release with
the same project name:

```bash
cd /opt/rmbl/sensor-suite-dashboard/releases/<previous-good-commit>
sudo docker compose -p rmbl-dashboard -f compose.yaml -f compose.prod.yaml -f compose.small.yaml up -d --build
```

Keep the previous release directory and its operator config copies until the new
release is accepted. CloudFront caching is disabled, so no invalidation is needed.
If only `realip.prod.conf` or the secret changed, recreate the proxy instead:
`sudo docker compose -p rmbl-dashboard -f compose.yaml -f compose.prod.yaml -f compose.small.yaml up -d --force-recreate proxy`.

## Operator Configuration Notes

- `realip.prod.conf`: one `set_real_ip_from` per current `CLOUDFRONT_ORIGIN_FACING`
  range from `https://ip-ranges.amazonaws.com/ip-ranges.json` (not `CLOUDFRONT` edge
  ranges), plus `real_ip_header X-Forwarded-For;` and `real_ip_recursive off;`.
  The managed prefix list remains authoritative for the security group.
- `origin-verify.prod.secret`: exactly 64 hexadecimal characters (32 random bytes).
  Generate on the host without shell history, for example with `umask 077` and
  `openssl rand -hex 32 > ...`.
- Reference examples: `nginx/realip.prod.conf.example` and
  `nginx/origin-verify.prod.secret.example` (placeholders only).
- Comments in `compose.prod.yaml` that mention VPC origins, a service-managed
  CloudFront security group, or Compose v2.24.0 are stale; this runbook supersedes
  them. Changing those comments requires a code/configuration change.

## Known Limitations

- **Single-worker request queuing:** one synchronous Gunicorn worker handles one
  request at a time. Concurrent telemetry requests queue and can approach the
  Gunicorn 60 s, Nginx 70 s, and CloudFront response timeouts; healthchecks tolerate
  a long-running request before timing out. This is a temporary, low-volume public
  deployment; do not load test it.
- **Expensive historical queries:** 30-day and 90-day ranges fetch many daily S3
  objects and aggregate rows in memory. Latency, upstream requests, and memory use
  grow with the window; a long query blocks the single worker for other viewers.
- **HTTP origin:** CloudFront-to-origin traffic is cleartext HTTP. The prefix list
  and shared header restrict reachability but do not provide confidentiality.
- **Single-instance state:** Nginx rate limits and logs are per instance and reset
  on restart; the app-level limiter is disabled in Compose.
- **Data source:** the app uses anonymous S3 reads; signed reads/IAM delivery are
  not implemented.
- **Teardown:** remove the CloudFront distribution and origin security group rule,
  release the Elastic IP, remove release directories, and terminate the dedicated
  instance only after owner approval.

