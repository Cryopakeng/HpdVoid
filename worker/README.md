# Voting backend for hpdvoid.com (Windows PowerShell steps)

1. Install Node.js LTS from https://nodejs.org, then close and reopen PowerShell.
2. Open PowerShell in this `worker` folder and run, one at a time:
   npx wrangler login
   npx wrangler d1 create hpdvoid-votes        (copy the database_id it prints into wrangler.toml)
   npx wrangler d1 execute hpdvoid-votes --remote --file=schema.sql
   npx wrangler deploy
3. hpdvoid.com must be on the same Cloudflare account.
