# Jira All-in-One Analytics Dashboard

An all-in-one Jira analytics dashboard powered by **Google Apps Script → Google Sheets → GitHub Pages**.

## Architecture
- **`/gas/Code.gs`**: Google Apps Script backend that syncs Jira issues (main tasks + sub-tasks), **all 270+ field definitions and populated field values**, and **full changelog history** (`Jira_Issues`, `Jira_History`, `Jira_Field_Catalog`, `Sync_Meta`) into a Google Sheet and exposes a JSON Web App API.
- **`/docs`**: Static GitHub Pages dashboard (`index.html`, `styles.css`, `app.js`) with Chart.js visualizations, KPI cards, global search across all fields & history, All Fields Explorer, and per-issue Inspector modal.

## Quick Start
1. Follow [`gas/SETUP.md`](./gas/SETUP.md) to create a new Google Sheet, paste `gas/Code.gs`, configure your Jira Script Properties, run `testSyncLast7Days`, and deploy as a Web App.
2. Open the GitHub Pages site, click **Settings**, and paste your Apps Script Web App URL.
