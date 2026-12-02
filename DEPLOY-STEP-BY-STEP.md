# Deploy the backend on AWS: complete step-by-step guide

Follow the steps **in order**. Each step says where to click, what to type, what you should see, and what to write down.
`DEPLOY-AWS.md` is the short reference version of the same thing.

```
Vercel (frontend) ──HTTPS──> EC2 server: Nginx :443 ──> Node 24 + PM2 :5000 ──> RDS PostgreSQL
                                                │
                                                └── reads passwords from AWS Secrets Manager at startup
```

---

## Before you start

### You need
- An AWS account with a payment method added
- A **domain name** you control (for example `yourcompany.com`). The API will be `api.yourcompany.com`.
  This is required: your Vercel site uses HTTPS, and browsers block calls from an HTTPS site to a plain-HTTP API.
- Access to: **Render** (current backend), **MongoDB Atlas** (current data), **Vercel** (frontend), **Meta for Developers** (WhatsApp), your **domain provider** (GoDaddy, Hostinger, Namecheap…)

### Make a notes file
Create a text file **on your own computer** (not inside the project folder) called `aws-notes.txt`. You'll fill it in as you go:

```
RDS endpoint:               
RDS master secret ARN:      
crm_app password:           
Elastic IP:                 
EC2 instance ID:            
API domain:                 api.yourcompany.com
Vercel URL:                 https://....vercel.app
```

### Copy the current settings from Render
Render → your backend service → **Environment**. Copy every value into `aws-notes.txt`, especially:
`JWT_SECRET`, `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `NOTIFY_EMAIL`, `WA_ACCESS_TOKEN`, `WA_PHONE_NUMBER_ID`, `WA_BUSINESS_ACCOUNT_ID`, `WA_WEBHOOK_VERIFY_TOKEN`, `META_API_VERSION`, `MONGODB_URI`.

> `JWT_SECRET` **must be the same** on AWS, otherwise every user is logged out.

### Pick the region
In the AWS console (top right, next to your name), select **Asia Pacific (Mumbai) ap-south-1**. Check it is still Mumbai at every step; resources in another region won't see each other.

---

## Step 1: Push the code to GitHub

The server downloads the code from GitHub, so your local work must be there first. On your PC, in VS Code's terminal:

```bash
cd d:/CRM-RelaEstate/backend
git status                       # .env must NOT appear in the list (it is in .gitignore)
git checkout postgres-migration  # you are already on this branch
git add -A
git commit -m "Postgres migration, AWS deploy, Node 24"
git push origin postgres-migration
```

✅ Open GitHub → `crm-backend` → **Actions**. The **Test** job should turn green in a few minutes. If it's red, open it, copy the error and fix it before continuing.
(This does **not** change the live site. Only `main` deploys.)

**Is the repo private?** GitHub → repo → the label next to the name says *Private* or *Public*. Write it down; Step 12 is different for private repos.

---

## Step 2: Security groups (firewall rules)

AWS console → search **"VPC"** → left menu **Security groups** → **Create security group**.

### 2a. Server firewall: `crm-ec2-sg`
- Security group name: `crm-ec2-sg`
- Description: `CRM API server`
- VPC: leave the default one
- **Inbound rules** → Add rule three times:

| Type | Source |
|---|---|
| SSH | **My IP** |
| HTTP | Anywhere-IPv4 |
| HTTPS | Anywhere-IPv4 |

- Outbound rules: leave as is → **Create security group**

### 2b. Database firewall: `crm-rds-sg`
- **Create security group** again → name `crm-rds-sg`, description `CRM database`, same VPC
- **Inbound rules** → Add rule:
  - Type: **PostgreSQL** (port 5432)
  - Source: **Custom**, then click in the box and choose **`crm-ec2-sg`** from the list (a security group, not an IP)
- **Create security group**

✅ You now have two security groups. Only the server can talk to the database.

> "My IP" changes when your internet changes. If SSH stops working later, edit `crm-ec2-sg` and set the SSH rule to "My IP" again.

---

## Step 3: IAM role (lets the server read passwords)

Do this **before** creating the server so you can attach it at launch.

### 3a. Policy
AWS console → search **"IAM"** → **Policies** → **Create policy** → click the **JSON** tab, delete everything and paste:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "secretsmanager:GetSecretValue",
    "Resource": "arn:aws:secretsmanager:ap-south-1:*:secret:crm/prod/*"
  }]
}
```
**Next** → Policy name `crm-read-secrets` → **Create policy**.

### 3b. Role
IAM → **Roles** → **Create role**
- Trusted entity type: **AWS service** → Use case: **EC2** → Next
- Search and tick **`crm-read-secrets`**
- Search and tick **`AmazonSSMManagedInstanceCore`**
- Next → Role name: `crm-ec2-role` → **Create role**

✅ The role `crm-ec2-role` exists with 2 policies.

---

## Step 4: Create the database (RDS)

AWS console → search **"RDS"** → **Databases** → **Create database**.

| Setting | Choose |
|---|---|
| Creation method | **Standard create** |
| Engine | **PostgreSQL**, version **16.x** (latest 16) |
| Templates | **Free tier** (or Production if you want high availability) |
| DB instance identifier | `crm-db` |
| Master username | `postgres` |
| Credentials management | **Managed in AWS Secrets Manager** (you never see or type this password, which is normal) |
| Instance class | `db.t4g.micro` (free tier) |
| Storage | gp3, 20 GB, **Enable storage autoscaling** ticked |
| Compute resource | **Don't connect to an EC2 compute resource** |
| VPC | the default VPC (same one as Step 2) |
| Public access | **No** |
| VPC security group | **Choose existing** → remove `default`, add **`crm-rds-sg`** |
| Database authentication | Password authentication |
| Additional configuration → Initial database name | **leave empty** |
| Backup retention | **14 days** (if the free tier only allows 7, choose 7) |
| Encryption | enabled |
| Deletion protection | **ticked** |

Click **Create database**. It takes 5–15 minutes. Wait until Status = **Available**.

Then click **`crm-db`**:
- **Connectivity & security** tab → copy **Endpoint** (like `crm-db.abc123.ap-south-1.rds.amazonaws.com`) → `aws-notes.txt`
- **Configuration** tab → **Master credentials ARN** → copy it (starts with `arn:aws:secretsmanager:...:secret:rds!db-...`) → `aws-notes.txt`

### 4a. Temporary permission to read the master password
The server needs the master password **once**, in Step 9.
IAM → Roles → `crm-ec2-role` → **Add permissions** → **Create inline policy** → **JSON**:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "secretsmanager:GetSecretValue",
    "Resource": "PASTE-THE-MASTER-CREDENTIALS-ARN-HERE"
  }]
}
```
Next → name `temp-rds-master` → **Create policy**. (You'll delete it in Step 9.)

---

## Step 5: Create the server (EC2)

AWS console → search **"EC2"** → **Instances** → **Launch instances**.

| Setting | Choose |
|---|---|
| Name | `crm-api` |
| OS image | **Ubuntu** → **Ubuntu Server 24.04 LTS** (64-bit x86) |
| Instance type | `t3.small` |
| Key pair | **Create new key pair** → name `crm-key`, type RSA, format **.pem** → it downloads `crm-key.pem`. Keep it safe (e.g. `C:\Users\Hp\.ssh\crm-key.pem`); you can't download it again |
| Network settings → Edit | VPC: default. Firewall: **Select existing security group** → `crm-ec2-sg` |
| Storage | **20** GiB gp3 |
| Advanced details → **IAM instance profile** | **`crm-ec2-role`** |

Click **Launch instance**. Open the instance and copy the **Instance ID** (`i-0...`) → `aws-notes.txt`.

### 5a. Fixed IP address (Elastic IP)
EC2 → left menu **Elastic IPs** → **Allocate Elastic IP address** → **Allocate**.
Select the new IP → **Actions** → **Associate Elastic IP address** → Instance: `crm-api` → **Associate**.
Copy the IP → `aws-notes.txt`.

---

## Step 6: Connect to the server

**Option A (easiest): browser.** EC2 → Instances → select `crm-api` → **Connect** → tab **EC2 Instance Connect** → **Connect**. A black terminal opens in the browser.

**Option B: from your PC** (PowerShell):
```powershell
ssh -i C:\Users\Hp\.ssh\crm-key.pem ubuntu@<ELASTIC_IP>
```
Type `yes` the first time.

**Copy/paste in the terminal:**
- Copy: select text with the mouse, then **Ctrl + Insert** (or right-click → Copy). *Ctrl + C does not copy; it stops the running command.*
- Paste: **Shift + Insert** (or right-click → Paste)

All the commands from Step 7 to Step 15 are typed **in this server terminal**, not on your PC.

---

## Step 7: Install the software

Paste these one block at a time:

```bash
sudo apt update && sudo apt -y upgrade
```
(If a pink/purple screen asks about restarting services, press **Enter**.)

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt -y install nodejs git nginx certbot python3-certbot-nginx postgresql-client redis-server unzip jq
sudo npm i -g pm2
```

```bash
curl -s "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o awscliv2.zip && unzip -q awscliv2.zip && sudo ./aws/install
sudo systemctl enable --now redis-server
```

✅ Check:
```bash
node -v                         # v24.x.x
npm -v
pm2 -v
psql --version
aws --version
aws sts get-caller-identity     # shows "...assumed-role/crm-ec2-role/..."
redis-cli ping                  # PONG
```
If `aws sts get-caller-identity` says *Unable to locate credentials*: EC2 → instance → Actions → Security → **Modify IAM role** → `crm-ec2-role` → Update, wait 1 minute, try again.

---

## Step 8: Check the server can reach the database

```bash
pg_isready -h <RDS_ENDPOINT> -p 5432
```
✅ `accepting connections`.
❌ `no response`: check Step 2b (source must be `crm-ec2-sg`) and that RDS uses `crm-rds-sg`.

---

## Step 9: Create the app's database user

Why: the app shouldn't use the `postgres` admin user (AWS changes its password automatically). You create a normal user `crm_app` and a database `crm`.

**9a. Read the master password** (replace the ARN; keep the single quotes):
```bash
MASTER=$(aws secretsmanager get-secret-value --region ap-south-1 \
  --secret-id 'PASTE-MASTER-CREDENTIALS-ARN' --query SecretString --output text | jq -r .password)
echo ${#MASTER}
```
✅ Prints a number like `28` (the password length, not the password).
❌ `0` or AccessDenied → Step 4a policy missing or wrong ARN.

**9b. Make the app password and save it in a file** (so you can't lose it):
```bash
APP_PASS=$(openssl rand -base64 24 | tr -d '/+=')
echo "$APP_PASS" > ~/crm_app_pass.txt && chmod 600 ~/crm_app_pass.txt
cat ~/crm_app_pass.txt
```
Copy the printed password into `aws-notes.txt` → *crm_app password*.

**9c. Create the user and database** (replace the endpoint):
```bash
PGPASSWORD="$MASTER" psql "host=<RDS_ENDPOINT> user=postgres dbname=postgres sslmode=require" <<SQL
CREATE ROLE crm_app LOGIN PASSWORD '$APP_PASS';
GRANT crm_app TO postgres;
CREATE DATABASE crm OWNER crm_app;
SQL
```
✅ Prints `CREATE ROLE`, `GRANT ROLE` and `CREATE DATABASE`.
(The `GRANT` line is needed on PostgreSQL 16+, where RDS's `postgres` user isn't a full superuser; without it you get `must be able to SET ROLE "crm_app"`.)

**9d. Test the new user:**
```bash
PGPASSWORD="$APP_PASS" psql "host=<RDS_ENDPOINT> user=crm_app dbname=crm sslmode=require" -c "select current_user, current_database();"
```
✅ Shows `crm_app | crm`.

**9e. Clean up:** IAM → Roles → `crm-ec2-role` → tick `temp-rds-master` → **Remove**.

> Closed the terminal before copying the password? Run 9a again, then:
> `APP_PASS=$(openssl rand -base64 24 | tr -d '/+='); echo "$APP_PASS" > ~/crm_app_pass.txt; PGPASSWORD="$MASTER" psql "host=<RDS_ENDPOINT> user=postgres dbname=postgres sslmode=require" -c "ALTER ROLE crm_app PASSWORD '$APP_PASS';"`

---

## Step 10: Store the settings in Secrets Manager

First generate two random keys **on the server** and copy them to `aws-notes.txt`:
```bash
echo "TENANT_SECRET_KEY: $(openssl rand -base64 32)"
echo "CRON_SECRET:       $(openssl rand -hex 24)"
```

Everything goes into **one** secret, `crm/prod/app`. The app builds the database connection from the `username`/`password`/`host`/`port`/`dbname` rows and loads every other row as a setting.

AWS console → search **"Secrets Manager"** → **Store a new secret** → Secret type: **Other type of secret** → Key/value pairs → click **+ Add row** for each:

| Key | Value (from) |
|---|---|
| `username` | `crm_app` |
| `password` | the crm_app password from Step 9b (`cat ~/crm_app_pass.txt`) |
| `host` | the RDS endpoint |
| `port` | `5432` |
| `dbname` | `crm` |
| `JWT_SECRET` | Render (exact same value) |
| `JWT_EXPIRE` | `30d` |
| `ALLOWED_ORIGINS` | your Vercel URL, e.g. `https://xxx.vercel.app` (if you also use a custom frontend domain, add it with a comma: `https://xxx.vercel.app,https://crm.yourcompany.com`) |
| `FRONTEND_URL` | your Vercel URL |
| `GMAIL_USER` | Render |
| `GMAIL_APP_PASSWORD` | Render |
| `NOTIFY_EMAIL` | Render |
| `WA_ACCESS_TOKEN` | Render |
| `WA_PHONE_NUMBER_ID` | Render |
| `WA_BUSINESS_ACCOUNT_ID` | Render |
| `WA_WEBHOOK_VERIFY_TOKEN` | Render |
| `META_API_VERSION` | Render (e.g. `v18.0`) |
| `CRON_SECRET` | generated above |
| `TENANT_SECRET_KEY` | generated above. **Never change this later** |
| `REDIS_URL` | `redis://127.0.0.1:6379` |
| `MONGODB_URI` | Render / Atlas. **Temporary**: delete in Step 18 |

No spaces before/after values. Encryption key: leave `aws/secretsmanager` → **Next** → name **`crm/prod/app`** (exactly) → **Next** → rotation off → **Store**.

✅ Check from the server:
```bash
aws secretsmanager get-secret-value --region ap-south-1 --secret-id crm/prod/app --query Name
```
Prints the name. AccessDenied → check the name is exactly `crm/prod/app` and the region is Mumbai.

---

## Step 11: Let the server read MongoDB Atlas (temporary)

The data copy reads from Atlas, and Atlas blocks unknown IPs.
Atlas → your project → **Network Access** → **Add IP Address** → enter the **Elastic IP** → comment `aws migration` → **Confirm**.
(You remove it in Step 18.)

---

## Step 12: Download the code on the server

### If the repo is private: add a deploy key first
```bash
ssh-keygen -t ed25519 -f ~/.ssh/github -N ""
cat ~/.ssh/github.pub
printf "Host github.com\n  IdentityFile ~/.ssh/github\n" >> ~/.ssh/config
```
Copy the printed line (starts with `ssh-ed25519`). GitHub → `crm-backend` → **Settings** → **Deploy keys** → **Add deploy key** → title `aws-server`, paste, leave "Allow write access" **unticked** → **Add key**.

```bash
cd ~ && git clone git@github.com:ForamMehta21/crm-backend.git
```
(Type `yes` if asked about the fingerprint.)

### If the repo is public
```bash
cd ~ && git clone https://github.com/ForamMehta21/crm-backend.git
```

### Then (both cases)
```bash
cd ~/crm-backend
git checkout postgres-migration
npm ci
```
✅ Ends without errors and shows `Generated Prisma Client`.

Create the server's `.env` (it only says **where** the secrets are; no passwords):
```bash
cat > .env <<'ENV'
NODE_ENV=production
PORT=5000
AWS_REGION=ap-south-1
AWS_SECRETS_IDS=crm/prod/app
ENV
chmod 600 .env
```

---

## Step 13: Create the tables and copy the data

> ⚠️ From here to Step 16, do it **in one sitting** at a quiet time (evening/weekend). Tell your team **not to use the CRM** for about 1 hour. Anything changed in the old system after the data copy would not appear in the new one.

```bash
cd ~/crm-backend
npm run db:migrate
```
✅ `All migrations have been successfully applied`.

**Practice run** (reads Atlas, writes nothing):
```bash
npm run data:audit
```
✅ Shows counts per collection. Read any warnings.

**Real copy:**
```bash
npm run data:migrate
```
**Check it:**
```bash
npm run data:verify
```
✅ The last line must say **VERIFIED (all rows belong to Goyam Consultancy)**.
❌ Otherwise **stop**. The live site is still on Render, so nothing is broken. Look at the files in `scripts/pg/reports/` (`ls scripts/pg/reports/`) and send me the message. Running `data:migrate` again is safe: rows already copied are skipped, never duplicated.

**Create the super admin** (manages all businesses; use an email that is *not* an existing CRM user):
```bash
npm run seed:superadmin -- your-super-email@example.com 'AStrongPassword123' "Your Name"
```

---

## Step 14: Start the API with PM2

```bash
cd ~/crm-backend
pm2 start server.js --name crm-api
pm2 logs crm-api --lines 20 --nostream
```
✅ You see `[Secrets] Loaded "crm/prod/app": DATABASE_URL, JWT_SECRET, ...` and `PostgreSQL Connected`.

```bash
curl http://localhost:5000/
curl http://localhost:5000/api/health
```
✅ `{"message":"Real Estate CRM API is running..."}` and a health JSON.

Make it start automatically after a reboot:
```bash
pm2 save
pm2 startup
```
`pm2 startup` prints a line starting with `sudo env PATH=...`. **Copy that line, paste it and press Enter.** Then:
```bash
pm2 save
pm2 install pm2-logrotate
```

---

## Step 15: Domain + HTTPS

> **No domain yet? Use the IP.** The Vercel site is HTTPS, so browsers block calls to a plain `http://<IP>` API (mixed content). Instead, use the free name `<IP-with-dashes>.sslip.io`: it always points to that IP and can get an HTTPS certificate. Example: Elastic IP `13.234.5.6` → `13-234-5-6.sslip.io`. Skip 15a, and use that name everywhere this guide says `api.yourcompany.com` (15b, 15c, Step 16, WhatsApp webhook). Switch to a real domain later by repeating 15a–16 with the new name.

### 15a. DNS record (at your domain provider)
Domain provider → DNS settings for `yourcompany.com` → **Add record**:
- Type: **A**
- Name/Host: `api`
- Value/Points to: the **Elastic IP**
- TTL: default

Wait 5–30 minutes. Check on your PC (PowerShell): `nslookup api.yourcompany.com`. It should show the Elastic IP.

### 15b. Nginx (replace `api.yourcompany.com` in **both** commands)
```bash
sudo tee /etc/nginx/sites-available/crm-api >/dev/null <<'NGINX'
server {
    listen 80;
    server_name api.yourcompany.com;
    client_max_body_size 20m;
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
```
✅ `syntax is ok` / `test is successful`.

### 15c. HTTPS certificate (free, renews automatically)
```bash
sudo certbot --nginx -d api.yourcompany.com --redirect -m your-email@example.com --agree-tos -n
```
✅ `Successfully deployed certificate`.
Open `https://api.yourcompany.com/api/health` in your browser. It should show the health JSON with a padlock.

---

## Step 16: Switch the frontend to the new API

Vercel → your frontend project → **Settings** → **Environment Variables**:
- Find **`REACT_APP_API_URL`** (create it if missing) → value `https://api.yourcompany.com` (no `/` at the end, no `/api`) → environment **Production** → Save
- **Deployments** → latest deployment → **⋯** → **Redeploy** (needed: React reads this value only at build time)

### WhatsApp webhook
Meta for Developers → your app → **WhatsApp** → **Configuration** → Webhook → **Edit**:
- Callback URL: `https://api.yourcompany.com/api/whatsapp/webhook`
- Verify token: the same `WA_WEBHOOK_VERIFY_TOKEN` → **Verify and save**

---

## Step 17: Test everything

On the Vercel site:
- [ ] Log in with your normal admin account
- [ ] Lead count matches the verify report
- [ ] Open a lead, add a comment, edit a field and save
- [ ] Notifications page loads
- [ ] Import/export a small Excel file
- [ ] Log in as the super admin and open the Businesses page
- [ ] Send yourself a WhatsApp test (if you use campaigns)

Errors? On the server: `pm2 logs crm-api --lines 50`. In the browser: F12 → Console. A **CORS** error means `ALLOWED_ORIGINS` in `crm/prod/app` doesn't match the site URL exactly; fix it and run `pm2 restart crm-api`.

If something is badly wrong, switch back: set `REACT_APP_API_URL` in Vercel to the Render URL and redeploy. Render still has the old system.

---

## Step 18: Clean up (after everything works)

1. Secrets Manager → `crm/prod/app` → **Retrieve secret value** → **Edit** → remove the `MONGODB_URI` row → Save. Then on the server: `pm2 restart crm-api`
2. Atlas → Network Access → delete the Elastic IP entry
3. Server: `rm ~/crm_app_pass.txt`
4. RDS → `crm-db` → **Actions** → **Take snapshot** → name `crm-after-migration`
5. Keep Render running (but unused) for about a week as a fallback, then suspend it
6. Merge the code into the main branches on your PC:
   ```bash
   git checkout master && git merge postgres-migration && git push origin master
   git push origin master:main
   ```
   Then on the server: `cd ~/crm-backend && git fetch && git checkout --detach origin/main`

---

## Step 19 (optional): Automatic deploys from GitHub

After this, `git push origin master:main` tests the code and deploys it to the server by itself, with automatic rollback if it fails. Follow **DEPLOY-AWS.md → section 13** (13.1 to 13.5). In short:
1. IAM → Identity providers → add GitHub OIDC
2. IAM role `crm-github-deploy` (trust policy + SSM policy; use your Account ID and Instance ID)
3. Systems Manager → Fleet Manager: instance shows **Online**
4. GitHub repo → Settings → Environments: `production`; Variables: `AWS_DEPLOY_ROLE_ARN`, `EC2_INSTANCE_ID`, `AWS_REGION`, `API_URL`

---

## Everyday commands (on the server)

| What | Command |
|---|---|
| See logs | `pm2 logs crm-api` |
| Restart after changing a secret | `pm2 restart crm-api` |
| Status | `pm2 status` |
| Deploy latest main by hand | `cd ~/crm-backend && bash scripts/deploy.sh origin/main` |
| Upgrade Node | DEPLOY-AWS.md → "Upgrading Node" |

For error messages, see the **Troubleshooting** table at the end of DEPLOY-AWS.md.
