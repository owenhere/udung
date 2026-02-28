# MongoDB Backup Guide

This guide explains how to back up and restore MongoDB data using **MongoDB Database Tools** (`mongodump` and `mongorestore`).

---

## Step 1 — Download MongoDB Database Tools

1. Go to the official MongoDB download page:
   - **👉 https://www.mongodb.com/try/download/database-tools**

2. Select:
   - **Version:** Latest  
   - **Platform:** Windows  
   - **Package:** ZIP  

3. Click **Download**.

4. Extract the ZIP and add the `bin` folder to your system **PATH** so you can run `mongodump` and `mongorestore` from any terminal.

---

## Backup

### Backup one database (e.g. `resume-generator`)

```bash
mongodump --uri="mongodb://localhost:27017/resume-generator" --out=./backup
```

### Backup all databases

```bash
mongodump --uri="mongodb://localhost:27017" --out=./backup
```

### Backup with timestamped folder

Creates a folder like `backup-20260228-091535` so you don’t overwrite previous backups.

**Git Bash / Linux / macOS:**

```bash
mongodump --uri="mongodb://localhost:27017" --out=./backup-$(date +%Y%m%d-%H%M%S)
```

**Windows PowerShell:**

```powershell
mongodump --uri="mongodb://localhost:27017" --out=./backup-$(Get-Date -Format "yyyyMMdd-HHmmss")
```

**Windows CMD:**

```cmd
mongodump --uri="mongodb://localhost:27017" --out=./backup-%date:~-4,4%%date:~-10,2%%date:~-7,2%-%time:~0,2%%time:~3,2%%time:~6,2%
```

---

## Restore

Use the same `--uri` and the path to the backup directory you used when creating the backup.

```bash
mongorestore --uri="mongodb://localhost:27017" ./backup
```

Replace `./backup` with your actual backup directory (e.g. `./backup-20260228-091535`).

---

## Alternative: npm script (no tools install)

This project also has a Node-based backup script that uses the existing `mongodb` package. No need to install MongoDB Database Tools.

```bash
npm run backup-mongodb
```

Backups are written to `backup/<timestamp>/` as JSON files (one file per collection). Use this if you prefer not to install `mongodump` or need a quick JSON export.
