# Daily Time Drafter — Plain-English Launch Guide (No Coding Needed)

Everything in the code is now ready to deploy. Follow these **5 click-by-click steps** to go live on HTTPS and connect real Asana accounts.

---

## Step 1: Create Your App on Render (Gets You a Live HTTPS Website)
1. Push this folder to your GitHub repository (if it isn't already updated).
2. Go to **https://render.com** and sign up for a free account (sign in with GitHub).
3. Click **New + → Blueprint** (or **New + → Web Service**).
4. Pick your `daily-time-drafter` GitHub repo.
   - Render automatically detects `render.yaml` and sets everything up for you!
5. After it builds (~2 minutes), copy your live URL — it will look like:
   `https://daily-time-drafter.onrender.com`

---

## Step 2: Create Your Asana App (Free)
1. Go to the **Asana Developer Console**: **https://app.asana.com/0/my-apps**
2. Click **Create new app**.
   - Name: `Daily Time Drafter`
   - Purpose: *Time & progress drafting*
3. Open **OAuth** in the left sidebar:
   - Under **Redirect URLs**, paste:
     `https://YOUR-RENDER-URL.onrender.com/auth/asana/callback`
     *(replace with your exact URL from Step 1)*
   - Click **Add**.
4. Copy two strings from that page:
   - **Client ID**
   - **Client Secret**
5. Keep **Manage Distribution** set to your own workspace while testing first.

---

## Step 3: Get an AI Key (Free Tier Available)
1. Go to **Google AI Studio**: **https://aistudio.google.com/apikey**
2. Click **Create API key** and copy it.
   *(Prefer OpenAI? You can use an OpenAI key instead — just set `LLM_PROVIDER=openai`.)*

---

## Step 4: Paste Those Values Into Render
In your Render dashboard → **daily-time-drafter → Environment**:

| Variable | What to paste |
| :--- | :--- |
| `ASANA_CLIENT_ID` | Client ID from Step 2 |
| `ASANA_CLIENT_SECRET` | Client Secret from Step 2 |
| `ASANA_REDIRECT_URI` | `https://YOUR-RENDER-URL.onrender.com/auth/asana/callback` |
| `GEMINI_API_KEY` | API key from Step 3 |
| `LLM_PROVIDER` | `gemini` |
| `SESSION_SECRET` | *(Leave as-is — Render auto-generates a secure random value)* |

Click **Save Changes** — Render restarts automatically (~30 seconds).

---

## Step 5: Test End-to-End, Then Submit to Asana Marketplace
1. Open your live Render URL.
2. Click **Connect Asana** in the top header → approve access.
3. Verify your real incomplete Asana tasks appear in the left panel.
4. Draft a day, click **Approve**, and check your Asana task to confirm the update posted!
   - On Asana **Advanced / Enterprise**, it creates a native **Time Tracking Entry** *plus* a progress comment.
   - On Asana **Free / Starter**, it automatically falls back to a clean **task comment**.
5. Once happy, update the contact email in `privacy.html` and `support.html`, then go back to **Asana Developer Console → Manage Distribution → Any workspace → Submit for review**.
   - Privacy Policy URL: `https://YOUR-RENDER-URL.onrender.com/privacy.html`
   - Support Page URL: `https://YOUR-RENDER-URL.onrender.com/support.html`
   - Attach your icon, 2–4 screenshots, and a 60–90s screen recording of Step 5!
