# Open Chat

A small account-free group chat. Enter a display name to join The Lounge. Messages are shared with everyone currently connected and saved in SQLite. Locally, the app uses `data/chat.db`; on Render, it connects to Turso using `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. The latest 100 messages and join/leave notices are shown to people who join. Existing `data/messages.jsonl` history is imported into an empty database on first startup.

## Run it

Requires Node.js 20 or newer. From this folder, run:

```powershell
node server.js
```

Then open [http://localhost:3000](http://localhost:3000). Set the `PORT` environment variable to use a different port.

The chat has no account system; users join with a display name. Keep the `data` folder when moving or backing up a local installation if you want to preserve chat history.

## Free public hosting (Render + Turso)

1. Create a Turso account and a database named `open-chat-db`. In the database details, copy its database URL and create an authentication token. Keep the token private.
2. Create an empty GitHub repository for this project. In PowerShell, from this folder, run:

   ```powershell
   git init
   git add .
   git commit -m "Prepare chat for hosting"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/open-chat.git
   git push -u origin main
   ```

   Replace `YOUR-USERNAME` with your GitHub username and use the URL of the repository you created.
3. In Render, choose **New > Blueprint**, connect that GitHub repository, and create the service from `render.yaml`.
4. When Render asks for the two unsynced environment variables, enter the Turso database URL as `TURSO_DATABASE_URL` and the token as `TURSO_AUTH_TOKEN`. Keep these secrets in Render; do not add them to GitHub.
5. Wait for the first deploy to finish, then open the `onrender.com` URL shown on the Render service page.

Render's free web service sleeps after 15 minutes without traffic and can take about a minute to wake on the next visit. The chat history remains in Turso across app restarts and deploys. Check the current free usage limits for both providers before relying on them for a busy chat.
