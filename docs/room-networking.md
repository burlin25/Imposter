# Room networking

GitHub Pages serves the game. The device that creates the room maintains the current round, and players connect using WebRTC. A guest can recover a dropped connection while the hosting tab is still running. Room updates have version numbers so a returning player can catch up without going back to an earlier screen.

## Enable a relay

For networks that block direct connections, set up a TURN service and a server endpoint that issues temporary credentials. The endpoint must use HTTPS in production, allow requests from the game's origin, and return JSON containing an `iceServers` array of standard WebRTC ICE server configurations. Include TURN over TLS on port 443 if your provider supports it. Keep the provider's long-lived secret on the server and rate-limit credential issuance. Set the credential lifetime to cover a full game.

Set the GitHub Actions repository variable `IMPOSTER_TURN_URL` to the credential endpoint URL and run the Pages deployment. For local testing, set `VITE_IMPOSTER_TURN_URL` in `.env.local`. The URL is public build configuration. Without it, or when the credential endpoint is unavailable, the game attempts a direct connection.
