# GitHub login for hpdvoid.com

1. GitHub: Settings > Developer settings > OAuth Apps > New OAuth App
   - Homepage URL: https://hpdvoid.com
   - Authorization callback URL: https://api.hpdvoid.com/auth/callback
   - Copy the Client ID, generate a Client secret.
2. In this folder, with Node installed:
   ```
   npx wrangler login
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   npx wrangler secret put SESSION_SECRET     # paste any long random string, e.g. from: openssl rand -hex 32
   npx wrangler deploy
   ```
3. The domain hpdvoid.com must be on the same Cloudflare account.
