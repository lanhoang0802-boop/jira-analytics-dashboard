# Google Sheet & Apps Script Setup Guide

## 1. Create a Brand-New Google Sheet
1. Go to [sheets.new](https://sheets.new) to create a new Google Sheet (e.g. `Jira Analytics All-in-One DB`).
2. Open **Extensions → Apps Script**.
3. Delete any starter code in `Code.gs`, paste the contents of [`Code.gs`](./Code.gs), and save (`Ctrl+S`).

## 2. Configure Jira Credentials in Script Properties
1. In the Apps Script editor, click **Project Settings** (gear icon) → **Script Properties** → **Add script property**.
2. Add:
   - `JIRA_BASE_URL`: `https://kolbiss.jira.com`
   - `JIRA_EMAIL`: `lanhoang0802@gmail.com`
   - `JIRA_API_TOKEN`: *(your Jira API token)*
   - `APP_PIN` *(optional)*: A passcode if you want the web dashboard to require a PIN.
   *(Leave `SPREADSHEET_ID` blank when the script is created inside your Google Sheet.)*

## 3. Run the 7-Day Test Sync
1. In the Apps Script editor toolbar, select `testSyncLast7Days` and click **Run**.
2. Authorize the script when prompted.
3. Check your Google Sheet — 4 tabs will be populated automatically:
   - `Jira_Issues`: All main tasks & sub-tasks from the last 7 days, including `All Fields JSON` with every non-empty field.
   - `Jira_History`: Every changelog entry (timestamp, author, field, old value, new value).
   - `Jira_Field_Catalog`: All Jira fields (`Field ID`, `Field Name`, `Custom`, `Schema Type`).
   - `Sync_Meta`: Sync run history and counts.

## 4. Deploy as Web App
1. Click **Deploy → New deployment → Web app**.
2. Set **Execute as:** `Me` and **Who has access:** `Anyone`.
3. Copy the **Web app URL** (`https://script.google.com/macros/s/.../exec`).
4. Paste it into **Settings** in the GitHub Pages dashboard.
5. *(Optional)* Run `installHourlySyncTrigger` once to auto-sync the last 7 days every hour.
