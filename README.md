# NoteSnap

A tiny web app powered by Gemini that turns photos of notes or receipts into a clean action card backed by structured JSON (`title`, `summary`, and 3 `action_items`). No login screen.

## Quick Start

1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure your Gemini API key:
   ```bash
   copy .env.example .env
   ```
   Then set `GEMINI_API_KEY` in `.env` (or export it in your shell).
   *(You can also paste a key directly in the top-right **API Key** button for your browser session.)*
3. Start the server:
   ```bash
   npm start
   ```
4. Open `http://localhost:3000`.

## API

- `GET /api/health` — Returns server status and whether `GEMINI_API_KEY` is configured.
- `POST /api/analyze` — Accepts `{ imageBase64, mimeType, isSample }` and returns:
  ```json
  {
    "title": "...",
    "summary": "...",
    "action_items": ["...", "...", "..."]
  }
  ```
