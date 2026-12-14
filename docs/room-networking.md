# Room networking

GitHub Pages serves the game. The device that creates the room maintains the current round, and players connect using WebRTC. A guest can recover a dropped connection while the hosting tab is still running. Room updates have version numbers so a returning player can catch up without going back to an earlier screen.

## Turnix on Cloudflare Workers Free

Turnix's free plan includes 10 GB of relay traffic per month. The [credential endpoint returns HTTP 429 at the quota](https://turnix.io/docs/concepts/usage-limits). Use the Workers Free plan for the credential endpoint.

1. In Turnix, create an API token for the Imposter project.
2. Deploy the worker with `npx wrangler deploy --config relay/wrangler.jsonc`. Add the Turnix token as a Worker secret with `npx wrangler secret put TURNIX_API_TOKEN --config relay/wrangler.jsonc`.
3. Set the GitHub Actions repository variable `IMPOSTER_TURN_URL` to the Worker's HTTPS address ending in `/ice`. Run **Deploy to GitHub Pages** on `main`.
4. Refresh both devices, create a fresh room, and test with the guest on cellular or MSUNet Guest.

The worker limits credential requests per IP, checks the game's browser origin, and issues TURN credentials that expire after four hours. Keep the Turnix API token in the Worker secret. The Worker URL can appear in the public build.

The worker prefers Turnix's EU Central region after a relay-only browser test passed there. Turnix can choose another free region if EU Central is unavailable.

## Use another provider

For networks that block direct connections, set up a TURN service and a server endpoint that issues temporary credentials. The endpoint must use HTTPS in production, allow requests from the game's origin, and return JSON containing an `iceServers` array of standard WebRTC ICE server configurations. Include TURN over TLS on port 443 if your provider supports it. Keep the provider's long-lived secret on the server and rate-limit credential issuance. Set the credential lifetime to cover a full game.

Set the GitHub Actions repository variable `IMPOSTER_TURN_URL` to the credential endpoint URL and run the Pages deployment. For local testing, set `VITE_IMPOSTER_TURN_URL` in `.env.local`. The URL is public build configuration. Without it, or when the credential endpoint is unavailable, the game attempts a direct connection.
