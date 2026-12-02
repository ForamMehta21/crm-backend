# Deploy the backend on AWS: EC2 + RDS PostgreSQL + Secrets Manager

Region used below: **ap-south-1 (Mumbai)**. Replace `<ACCOUNT_ID>`, `<RDS_ENDPOINT>` and `api.example.com` with your values.

How it fits together:

```
Vercel (frontend) ──HTTPS──> EC2: Nginx :443 ──> Node (PM2) :5000 ──SSL──> RDS PostgreSQL (private)
                                                     │
                                                     └── at startup reads secrets via the EC2 IAM role
                                                         crm/prod/app  (JWT_SECRET, Gmail, WhatsApp…)
                                                         crm/prod/db   (app DB user → DATABASE_URL)
```

No passwords are stored on the server. The EC2 `.env` only says *which* secrets to read.
Locally nothing changes: without `AWS_SECRETS_IDS` the app uses `backend/.env`.

---

## 1. Security groups (VPC → Security Groups)

| Name | Inbound rules |
|---|---|
| `crm-ec2-sg` | 22 from **your IP only**; 80 and 443 from anywhere |
| `crm-rds-sg` | 5432 **only from `crm-ec2-sg`** (pick the security group as the source, not an IP) |

## 2. Create the RDS PostgreSQL database (RDS → Create database)

- Standard create, **PostgreSQL 16 or 17**
- Templates: Free tier (or Production)
- DB instance identifier: `crm-db`
- Master username: `postgres`
- **Credentials management: "Managed in AWS Secrets Manager"**. RDS creates and stores the master password for you, so you never type it.
- Instance: `db.t4g.micro` (free tier) or `db.t4g.small`; storage 20 GB gp3, autoscaling on
- Connectivity: same VPC as EC2, **Public access: No**, security group `crm-rds-sg`
- Additional configuration: Initial database name: leave empty (created in step 4)
- Backups **14 days**, encryption on, **Deletion protection on**
- Create, and wait until the status is *Available*. Copy the **Endpoint** (`crm-db.xxxx.ap-south-1.rds.amazonaws.com`).

## 3. Create the EC2 server (EC2 → Launch instance)

- Ubuntu Server 24.04, `t3.small`, key pair for SSH, security group `crm-ec2-sg`, 20 GB disk
- Elastic IPs → Allocate → Associate with this instance
- SSH in and install the tools:

```bash
sudo apt update && sudo apt -y upgrade
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt -y install nodejs git nginx certbot python3-certbot-nginx postgresql-client redis-server unzip jq
sudo npm i -g pm2
# AWS CLI v2
curl -s "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o awscliv2.zip && unzip -q awscliv2.zip && sudo ./aws/install
sudo systemctl enable --now redis-server   # only listens on 127.0.0.1 (used by WhatsApp campaigns)
```

## 4. Create the app's own database user

The app uses its own user (`crm_app`), not the RDS master user. The master secret is rotated automatically by RDS, and the app shouldn't depend on it.

First give the EC2 instance temporary access to the master secret (step 6 sets the final permissions), or run these commands from AWS CloudShell in the same VPC.

```bash
# Master password from the RDS-managed secret (RDS → crm-db → Configuration → Master credentials ARN)
MASTER=$(aws secretsmanager get-secret-value --region ap-south-1 \
  --secret-id '<RDS_MASTER_SECRET_ARN>' --query SecretString --output text | jq -r .password)

APP_PASS=$(openssl rand -base64 24 | tr -d '/+=')   # strong password for the app user
echo "Save this for step 5: $APP_PASS"

PGPASSWORD="$MASTER" psql "host=<RDS_ENDPOINT> user=postgres dbname=postgres sslmode=require" <<SQL
CREATE ROLE crm_app LOGIN PASSWORD '$APP_PASS';
CREATE DATABASE crm OWNER crm_app;
SQL
```

## 5. Create the secrets (Secrets Manager → Store a new secret → "Other type of secret")

**Secret 1: `crm/prod/db`** (database connection; key/value pairs):

| Key | Value |
|---|---|
| username | `crm_app` |
| password | the `APP_PASS` from step 4 |
| host | `<RDS_ENDPOINT>` |
| port | `5432` |
| dbname | `crm` |

The app builds `DATABASE_URL` from these, URL-encoding the password and adding `sslmode=require`.

**Secret 2: `crm/prod/app`** (application settings; key/value pairs):

| Key | Value |
|---|---|
| JWT_SECRET | **same value as on Render today** (otherwise everyone is logged out) |
| JWT_EXPIRE | `30d` |
| ALLOWED_ORIGINS | `https://<your-vercel-app>.vercel.app` (comma-separated if several) |
| FRONTEND_URL | `https://<your-vercel-app>.vercel.app` |
| GMAIL_USER / GMAIL_APP_PASSWORD / NOTIFY_EMAIL | as today |
| WA_ACCESS_TOKEN / WA_PHONE_NUMBER_ID / WA_BUSINESS_ACCOUNT_ID / WA_WEBHOOK_VERIFY_TOKEN / META_API_VERSION | as today |
| CRON_SECRET | a random string |
| TENANT_SECRET_KEY | a random string (`openssl rand -base64 32`). Encrypts each business's WhatsApp token and Gmail password. **Never change it** |
| REDIS_URL | `redis://127.0.0.1:6379` |
| MONGODB_URI | Atlas URI. **Only during the data migration; delete this key afterwards** |

Leave automatic rotation **off** for both secrets (see step 12 for manual rotation).

## 6. Let EC2 read the secrets (IAM)

IAM → Policies → Create policy (JSON), name `crm-read-secrets`:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "secretsmanager:GetSecretValue",
    "Resource": "arn:aws:secretsmanager:ap-south-1:<ACCOUNT_ID>:secret:crm/prod/*"
  }]
}
```

IAM → Roles → Create role → AWS service **EC2** → attach `crm-read-secrets` **and `AmazonSSMManagedInstanceCore`** (needed by the CI/CD deploys in step 13, and gives you Session Manager instead of SSH) → name `crm-ec2-role`.
EC2 → your instance → Actions → Security → **Modify IAM role** → `crm-ec2-role`.

Check from the server: `aws secretsmanager get-secret-value --region ap-south-1 --secret-id crm/prod/app --query Name`

## 7. Install the backend

```bash
cd ~ && git clone https://github.com/ForamMehta21/crm-backend.git && cd crm-backend
git checkout postgres-migration        # main/master once merged
npm ci                                 # also runs prisma generate

cat > .env <<'ENV'
NODE_ENV=production
PORT=5000
AWS_REGION=ap-south-1
AWS_SECRETS_IDS=crm/prod/app,crm/prod/db
ENV
chmod 600 .env
```

## 8. Create the tables and copy the data

```bash
npm run db:migrate      # creates the tables in RDS
npm run data:migrate    # copies Atlas → RDS (Atlas is only read)
npm run data:verify     # must end with: VERIFIED (all rows belong to Goyam Consultancy)
npm run seed:superadmin -- <your-email> '<strong-password>' "Your Name"   # the super admin who manages businesses
```

If `data:verify` doesn't say VERIFIED, stop and check `scripts/pg/reports/`. Production keeps running on the old setup until you finish the go-live steps.

## 9. Run with PM2

```bash
pm2 start server.js --name crm-api
pm2 logs crm-api --lines 20     # expect: [Secrets] Loaded "crm/prod/app"… / PostgreSQL Connected
pm2 save && pm2 startup          # run the command it prints, so the app starts after reboots
pm2 install pm2-logrotate
curl http://localhost:5000/      # {"message":"Real Estate CRM API is running..."}
```

## 10. Nginx + HTTPS

DNS: an **A record** for `api.example.com` pointing to the Elastic IP.

```bash
sudo tee /etc/nginx/sites-available/crm-api >/dev/null <<'NGINX'
server {
    listen 80;
    server_name api.example.com;
    client_max_body_size 20m;            # lead import uploads
    location / {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
NGINX
sudo ln -s /etc/nginx/sites-available/crm-api /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d api.example.com --redirect -m <your-email> --agree-tos
```

## 11. Switch over

1. Vercel → Project → Settings → Environment Variables: set the API URL variable to `https://api.example.com`, then redeploy
2. Meta (WhatsApp) → Webhook URL: `https://api.example.com/api/whatsapp/webhook`. The same URL serves every business: the CRM tells them apart by the WhatsApp phone number ID. Each business's verify token is accepted.
3. Log in, check the lead count (should match the verify report), add a comment, check notifications
4. Remove `MONGODB_URI` from `crm/prod/app`, then `pm2 restart crm-api`
5. RDS → Snapshots → take a manual snapshot `crm-after-migration`

## 12. Day-to-day

| Task | How |
|---|---|
| Deploy new code | Push to `main` (CI/CD, step 13). Manually on the server: `bash scripts/deploy.sh origin/main` |
| Change a setting/secret | Edit it in Secrets Manager, then `pm2 restart crm-api` (secrets are read at startup) |
| Rotate the DB password | `ALTER ROLE crm_app PASSWORD '<new>';` as master, update `password` in `crm/prod/db`, then `pm2 restart crm-api` |
| Logs | `pm2 logs crm-api` |
| Backups | RDS automated backups (14 days) + manual snapshot before big changes |

### Upgrading Node (e.g. 20 → 24)

The Node version lives in `.nvmrc` (CI reads it; `deploy.sh` refuses to deploy if the server's major version differs). Order matters: **upgrade the server first, then push the commit that changes `.nvmrc`**.

```bash
# On the EC2 server (SSH or Session Manager), as ubuntu
node -v                                                     # current version
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt -y install nodejs                                  # replaces Node 20 with 24
node -v && npm -v                                           # expect v24.x

cd ~/crm-backend
rm -rf node_modules && npm ci --omit=dev                    # rebuild packages + prisma generate for the new Node
sudo npm i -g pm2                                           # reinstall PM2 under the new Node
pm2 update                                                  # restart the PM2 daemon on the new Node
pm2 restart crm-api --update-env
pm2 logs crm-api --lines 20                                 # expect: PostgreSQL Connected
curl http://localhost:5000/api/health
pm2 startup                                                 # run the command it prints (startup script points at the new node)
pm2 save
```

If anything breaks: `sudo apt -y install nodejs=20.*` after re-running `setup_20.x`, then repeat the `npm ci` / `pm2 update` steps.

**Cost (approx.):** Secrets Manager $0.40 per secret per month (3 secrets including the RDS master one, about $1.20), plus EC2 and RDS (free tier for the first 12 months on t3.micro/t4g.micro).

## 13. CI/CD with GitHub Actions

File: `.github/workflows/ci-cd.yml`.

```
push any branch / PR ──> Test: PostgreSQL 16 → npm ci → prisma migrate deploy → migrations match schema? → seed → start API → smoke test
push to main ─────────> Test ──pass──> Deploy: GitHub OIDC → AWS role → SSM Run Command on EC2 → scripts/deploy.sh <commit>
                                       deploy.sh: fetch → checkout → npm ci → db:migrate → pm2 reload → /api/health
                                                  any failure → previous commit restored automatically
```

No SSH port opened to GitHub and no AWS keys stored in GitHub: Actions gets short-lived credentials through OIDC.
Until `EC2_INSTANCE_ID` is set, only the Test job runs.

### 13.1 Let GitHub sign in to AWS (once)

IAM → Identity providers → Add provider → **OpenID Connect**
- Provider URL: `https://token.actions.githubusercontent.com`
- Audience: `sts.amazonaws.com`

### 13.2 Deploy role `crm-github-deploy`

IAM → Roles → Create role → **Custom trust policy**:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:ForamMehta21/crm-backend:environment:production"
      }
    }
  }]
}
```

Permissions → Create inline policy (JSON), name `crm-deploy-ssm`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": [
        "arn:aws:ec2:ap-south-1:<ACCOUNT_ID>:instance/<INSTANCE_ID>",
        "arn:aws:ssm:ap-south-1::document/AWS-RunShellScript"
      ]
    },
    {
      "Effect": "Allow",
      "Action": ["ssm:GetCommandInvocation", "ssm:ListCommandInvocations"],
      "Resource": "*"
    }
  ]
}
```

Copy the role ARN (`arn:aws:iam::<ACCOUNT_ID>:role/crm-github-deploy`).

### 13.3 Check the server is reachable by SSM

- The EC2 role has `AmazonSSMManagedInstanceCore` (step 6). The SSM agent is pre-installed on Ubuntu 24.04.
- Systems Manager → Fleet Manager: the instance shows **Online** (can take a few minutes after attaching the role).
- If the GitHub repo is **private**, the server must be able to `git fetch`: on the server run `ssh-keygen -t ed25519 -f ~/.ssh/github -N ""`, add `~/.ssh/github.pub` in GitHub → repo → Settings → Deploy keys (read-only), then
  `git remote set-url origin git@github.com:ForamMehta21/crm-backend.git` and add to `~/.ssh/config`:
  `Host github.com` / `IdentityFile ~/.ssh/github`. Test with `git fetch`.

### 13.4 GitHub settings (repo → Settings)

- **Environments → New environment `production`**. Optional: *Required reviewers* = you, so every deploy waits for your click.
- **Secrets and variables → Actions → Variables** (repository variables, not secrets):

| Variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | `arn:aws:iam::<ACCOUNT_ID>:role/crm-github-deploy` |
| `EC2_INSTANCE_ID` | `i-0123…` (setting this turns deploys on) |
| `AWS_REGION` | `ap-south-1` |
| `API_URL` | `https://api.example.com` (optional: health check over the internet after deploy) |
| `APP_DIR` | optional, default `/home/ubuntu/crm-backend` |

### 13.5 Use it

- Work on a branch / `master` → push → the **Test** job runs (green tick in GitHub).
- Go live: `git push origin master:main` → Test, then Deploy. Watch it in GitHub → Actions.
- Re-deploy without a new commit: Actions → CI/CD → **Run workflow** on `main`.
- Check what is live: `curl https://api.example.com/api/health` → `"commit": "<short sha>"`.
- Schema changes: `npm run db:migrate:dev -- --name <change>` locally and commit the new `prisma/migrations/` folder. CI fails if `schema.prisma` changed without a migration; deploy applies it before restarting.
- A failed deploy rolls back the code automatically; database migrations are not rolled back, so keep them additive (add columns/tables; remove old ones in a later release).

## Troubleshooting

| Message | Fix |
|---|---|
| `Startup failed: ... is not authorized to perform: secretsmanager:GetSecretValue` | IAM role not attached to the instance, or the policy's ARN/region doesn't match |
| `Startup failed: ... could not load credentials` | No IAM role on the instance (step 6) |
| `PostgreSQL Connection Error: Can't reach database server` | `crm-rds-sg` must allow 5432 from `crm-ec2-sg`; EC2 and RDS must be in the same VPC |
| `password authentication failed for user "crm_app"` | The `password` in `crm/prod/db` doesn't match step 4 |
| Deploy: `Could not assume role with OIDC` | Trust policy `sub` must be exactly `repo:ForamMehta21/crm-backend:environment:production`, and the GitHub environment must be named `production` |
| Deploy: `InvalidInstanceId` | Instance not Online in Fleet Manager: attach `AmazonSSMManagedInstanceCore` to `crm-ec2-role`, wait a few minutes |
| Deploy: `git fetch` permission denied | Private repo: add the deploy key (13.3) |
| Deploy: "Rolled back" in the log | The new commit failed migrations or `/api/health`. The old version is still running; read the log above it in the Actions output |
| CORS error in the browser | Add the Vercel domain to `ALLOWED_ORIGINS` in `crm/prod/app`, then `pm2 restart crm-api` |
