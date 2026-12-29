# SQL Explorer

A lightweight, browser-based SQL Server explorer. Connect with a connection string, browse databases, tables and views, inspect columns and relationships, view and edit data, and run ad‑hoc SQL queries — all from a clean web UI.

## Features

- Connect to Microsoft SQL Server using a standard connection string
- Browse databases, tables and views
- Search values: find a text in every column of every table across the selected databases, with progress per database, and open any matching row
- Databases with views have a Views tab: search by view or column name, sort and page through them
- Inspect table columns, foreign keys and relationships
- Visualize database relations (D3-powered diagrams)
- View and page through table data
- Databases open on Tables, and tables and views open on Data (empty tables open on Structure)
- Tables initially show only non-nullable columns; the column chooser can restore or customize the selection
- Identify primary-key and foreign-key columns by their yellow and cyan key icons
- Ctrl-click an underlined non-primary-key value to inspect matching rows in other tables with a single-column primary key; a sole match opens immediately
- Ctrl-click foreign-key values to follow declared references, including composite keys and differently named columns
- Related-row links appear after matching rows are confirmed
- Related-row popups initially show required columns, with a toggle for optional values
- Filter all related-row properties and values when the row has more than 20 columns
- Open a related table from its popup, reusing an existing tab when available
- Only the active tab is shown in the tab bar; use search to switch between open tabs, or close it to return to the most recently visited tab
- Search tabs (recently visited first, active tab last), databases and tables with the header search button or Shift+F; the button shows the open-tab count and object results show their database
- Close tabs from the search popup and undo the last close there within ten seconds
- Open a new connection using the unplug button in the header
- Copy the active tab's connection string with the button before the engine logo; a notification confirms the copy
- Run ad‑hoc SQL queries with a CodeMirror-based editor (SQL syntax + linting)
- View definitions of views
- Auto-detects the database engine from the connection string and updates the header branding
- Modern UI built with Tailwind CSS + daisyUI

## Tech Stack

- **Backend:** Node.js, Express 5, TypeScript
- **Database driver:** `mssql`
- **Frontend:** Static HTML + vanilla JS, Tailwind CSS, daisyUI, D3.js, CodeMirror, JSONEditor
- **SQL parsing:** `node-sql-parser`

## Prerequisites

- [Node.js](https://nodejs.org/) 18+ (includes npm)
- A reachable Microsoft SQL Server instance and credentials

## Setup

1. Clone the repository:

   ```bash
   git clone https://github.com/theunrealhulk/sql-explorer.git
   cd sql-explorer
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Create a `.env` file in the project root:

   ```env
   # Port the web server listens on (defaults to 3000 if omitted)
   PORT=3000

   # Optional: pre-fills the connection string field in the UI
   DEFAULT_CONNECTION_STRING=Server=localhost,1433;User Id=sa;Password=YourPassword;TrustServerCertificate=True;
   ```

   > `DEFAULT_CONNECTION_STRING` is optional. If set, it is served to the UI as the default connection string so you don't have to type it each time. Never commit real credentials.

4. Build the project (compiles TypeScript, bundles the editor, and builds CSS):

   ```bash
   npm run build
   npm run build:css
   ```

## Running

### Production / one-off

```bash
npm start
```

Then open <http://localhost:3000> (or whatever `PORT` you configured).

### Development (auto-reload)

Runs the server with `nodemon`, rebuilding `dist/` from `src/` on changes:

```bash
npm run dev
```

To rebuild Tailwind CSS on changes in a separate terminal:

```bash
npm run watch:css
```

## Usage

1. Start the server and open the app in your browser.
2. Paste a SQL Server **connection string** on the New connection tab and click **Connect** (a saved or configured connection opens automatically).
3. Pick a database from the server view, then drill into its tables and views, or press Shift+F to search.
4. Select a table to view its columns, relationships and data.
5. Open a SQL tab to write and run ad‑hoc queries against the selected database.

If no connection is saved or configured, the app opens a New connection tab.

Example connection string:

```text
Server=localhost,1433;User Id=sa;Password=YourPassword;TrustServerCertificate=True;
```

## npm Scripts

| Script | Description |
| --- | --- |
| `npm run build` | Compile TypeScript (`tsc`) and bundle the CodeMirror editor |
| `npm run build:css` | Build minified Tailwind/daisyUI CSS into `views/output.css` |
| `npm run build:editor` | Bundle the CodeMirror editor with esbuild |
| `npm start` | Run the compiled server from `dist/server.js` |
| `npm run dev` | Run the server with `nodemon` for development |
| `npm run watch:css` | Rebuild CSS on change |

## Project Structure

```text
src/
  server.ts                 # Express app: static assets, views, API routes
  routes/apiRoutes.ts       # REST endpoints (POST /api/*)
  controllers/              # Request handlers
  models/SqlServerModel.ts  # SQL Server data access logic
  config/db.ts              # Database connection helpers
  editor/                   # CodeMirror editor entry (bundled to views/vendor)
  input.css                 # Tailwind input stylesheet
views/                      # index.html + client JS + built assets
assets/                     # Database engine logos (SVG)
dist/                       # Compiled JS output (generated)
```

## API Overview

All endpoints are served under `/api` and accept `POST` (unless noted). They generally take a `connectionString` (and often `database`, `schema`, `table`) in the JSON body.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/connect` | Connect and list databases |
| `POST /api/db-stats` | Database statistics |
| `POST /api/objects` | List object categories |
| `POST /api/tables` | List tables |
| `POST /api/columns` | List columns for a table |
| `POST /api/primary-keys` | List table primary-key columns |
| `POST /api/foreign-key-references` | List outgoing foreign-key column mappings |
| `POST /api/foreign-key-lookup` | Check or fetch rows referenced by foreign-key values |
| `POST /api/matching-primary-keys` | Find candidate tables containing a primary-key value |
| `POST /api/primary-key-row` | Fetch a row by a single-column primary key |
| `POST /api/data` | Fetch table data |
| `POST /api/relations` | Table relationships |
| `POST /api/db-relations` | Database-wide relationships |
| `POST /api/view-definition` | View definition |
| `POST /api/view-row-counts` | Row counts for the requested views (SQL Server) |
| `POST /api/search-values` | Find a text in all columns of the selected databases (streams NDJSON progress) |
| `POST /api/schema` | Database schema |
| `POST /api/query` | Run an ad‑hoc SQL query |
| `POST /api/edit-meta` | Metadata for editing rows |
| `GET  /api/config` | Returns the default connection string (from `.env`) |

## Troubleshooting

- **Related-row lookup API unavailable:** rebuild with `npm run build`, then restart the running server so it loads the new API routes.
- **Logos or assets return 404 / not visible:** you're likely running a stale build. Stop the old server, then `npm run build` and restart with `npm start`. Hard-refresh the browser (`Ctrl+F5`).
- **Port already in use:** another process is on your `PORT`. Stop it or change `PORT` in `.env`.
- **Connection errors:** verify the SQL Server host/port, credentials, and that `TrustServerCertificate=True` is set if using a self-signed certificate.
