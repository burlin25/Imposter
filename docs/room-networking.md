# Room networking

GitHub Pages serves the game. The device that creates the room maintains the current round, and players connect using WebRTC. A guest can recover a dropped connection while the hosting tab is still running. Room updates have version numbers so a returning player can catch up without going back to an earlier screen.

## Enable Metered Open Relay

1. Open the [Metered Open Relay signup](https://dashboard.metered.ca/signup?tool=turnserver). Confirm the account is on the free Open Relay plan.
2. In **TURN Server & SFU → Credentials**, create a credential for Imposter. On its row, choose **Get credential → Show API Key** and copy the credential-scoped URL using your Metered domain. It has the form `https://<appname>.metered.live/api/v1/turn/credentials?apiKey=<credential-api-key>`.
3. On GitHub, open the Imposter repository's **Settings → Secrets and variables → Actions → Variables**. Set `IMPOSTER_TURN_URL` to that URL, then run the **Deploy to GitHub Pages** workflow on `main`.
4. Refresh both devices, create a fresh room, and test with the guest on cellular or MSUNet Guest. For an isolated relay check, use the [Metered TURN test](https://www.metered.ca/turn-server-testing) with the credential's TURN over TLS endpoint on port 443.

The URL is public build configuration. Use only the key for this TURN credential, which Metered documents for use in the browser. Keep the Metered account **Secret Key** out of GitHub Pages and the game bundle.

## Use another provider

For networks that block direct connections, set up a TURN service and a server endpoint that issues temporary credentials. The endpoint must use HTTPS in production, allow requests from the game's origin, and return JSON containing an `iceServers` array of standard WebRTC ICE server configurations. Include TURN over TLS on port 443 if your provider supports it. Keep the provider's long-lived secret on the server and rate-limit credential issuance. Set the credential lifetime to cover a full game.

Set the GitHub Actions repository variable `IMPOSTER_TURN_URL` to the credential endpoint URL and run the Pages deployment. For local testing, set `VITE_IMPOSTER_TURN_URL` in `.env.local`. The URL is public build configuration. Without it, or when the credential endpoint is unavailable, the game attempts a direct connection.
