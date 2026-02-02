# Resume Generate Chrome Extension

Chrome side panel extension for the resume generate app. Opens when you click the extension icon.

## Setup

1. Set the **App URL** in the side panel (e.g. `http://localhost:3000` or your deployed app URL).
2. Click **Open login page**, sign in to the app in the new tab, then click **I've logged in** in the side panel.

## Form

- **Profile** – accessible profiles from the app
- **Resume theme** – available resume templates
- **Com** * – company name
- **about** – about the company
- **Title** * – job title
- **JD** * – job description
- **Link** – job URL

After **Generate Resume**, the resume PDF downloads automatically. The form clears but the last company name stays visible with **Download Resume** and **Download Cover Letter** buttons.

## Hotkeys

- **Alt+Z** – set selected text as company (Com)
- **Alt+X** – set selected text as title (Title)
- **Alt+C** – set selected text as description (JD)
- **Alt+V** – set current tab URL as link (Link)

Select text on any page and use the hotkey; the side panel will pick up the value when opened (or immediately if already open).

## Build & load in Chrome

```bash
cd extension
npm install
npm run build
```

Then in Chrome: `chrome://extensions` → **Developer mode** → **Load unpacked** → select the `extension/dist` folder.
