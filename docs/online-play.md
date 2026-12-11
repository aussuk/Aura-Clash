# Online play

The browser app is a static site hosted on GitHub Pages. Supabase provides private room codes, authoritative match state, mod sharing, and realtime updates. The Edge Function validates actions and keeps each player's unrevealed board and private statuses hidden. A five-second state refresh is also used as a fallback if a realtime notification is missed.

Online setup is simultaneous: each player privately edits and submits their board once, then both choose their starting squares. During play, movement and exit-announcement changes stay local until the active player selects **Submit turn**. Exit scans resolve immediately and reveal the result to the scanning player; they still need to submit the turn to pass control to the opponent. The server validates each action and sends player-specific state. Pass-and-play keeps its immediate, sequential setup and turn flow.

Before starting a match or creating a room, choose the map's rows and columns (each can be 3–10). In an online room, the host's map size is used for both players.

When a player requests move highlights, the Edge Function calculates destinations using the authoritative match state and returns them only to that player. A mod whose movement rules depend on hidden board information can indirectly reveal clues through those highlights.

## Set up Supabase

1. Create a Supabase project on the Free plan. Save the project URL and the **anon/public** key; these are used by the browser.
2. Install the Supabase CLI and authenticate it. From the project directory, link the local project:

   ```sh
   npx supabase login
   npx supabase link --project-ref YOUR_PROJECT_REF
   ```

3. Apply the database migration and deploy the room function:

   ```sh
   npx supabase db push
   npx supabase functions deploy rooms --use-api
   ```

   The function uses Supabase's server-side `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` environment values. Never put the service-role key in the browser, a GitHub Pages variable, or a committed file. The function's JWT gateway check is disabled intentionally; every room operation is instead authenticated with a high-entropy player token, and the database is only accessed with the server-side service role.

4. In the Supabase dashboard, make sure Realtime is enabled for the project. The app uses private token-derived broadcast topics as update hints; match data itself is fetched from the Edge Function.

## Deploy the site to GitHub Pages

1. In the GitHub repository, open **Settings → Secrets and variables → Actions → Variables** and add:
   - `VITE_SUPABASE_URL`: the Supabase project URL.
   - `VITE_SUPABASE_ANON_KEY`: the Supabase anon/public key.
2. Enable GitHub Pages with **GitHub Actions** as the source, then push to `main` or run the **Deploy GitHub Pages** workflow.
3. Open the published site, create a room, and share its six-character code with your friend. The project URL is included in the site build; it can also be entered manually in the room form.

For local development, copy `.env.example` to `.env.local`, fill in the same project URL and anon/public key, then run `npm run dev`. Do not add a service-role key to any `VITE_` variable. The browser bundle is public, so all `VITE_` values must be safe to expose.

## Limits and mod safety

Rooms become inaccessible after seven days without activity; expired rows are purged the next time a room is created. There is no public room browser, turn clock, or local-network discovery. Supabase Free has usage quotas and may pause projects after inactivity; check the current Supabase plan details before sharing a long-lived game.

The base game and Shields are available as built-ins. Selected user-installed ZIP mods are uploaded when a room is created. Joining players can download the room's exact packages and are asked to approve installing them locally; SHA-256, mod ID, and version are checked before joining. The Edge Function runs uploaded mod code inside an isolated QuickJS WebAssembly interpreter with bounded memory, stack, and execution time. It receives no filesystem, network, or room-server APIs. A mod can still change gameplay and rules arbitrarily through the mod API; only join with packages you trust.

Online rooms accept up to eight uploaded mods and 10 MiB of ZIP data in total, subject to the existing per-package limits. The room stores package archives until it expires, so do not upload packages containing secrets. Room codes are credentials: share them only with intended players.
