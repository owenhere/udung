# Resume Generator

A Next.js app for generating tailored resumes and cover letters using OpenAI. Built with Next.js 15+, Tailwind CSS, NextAuth (credentials), MongoDB (native driver), and Handlebars for resume templates.

## Features

- **User portal**: Auth (login/register), dashboard with stats and charts, applications list and detail, generate resume from job description
- **Admin portal**: User management (assign profiles, ban/admin), profile management (JSON editor), prompt management, resume template management (HTML + Handlebars)
- Resume preview in iframe (template isolation), PDF and DOCX download
- GPT-4o-mini for resume, cover letter, and interest statement generation

## Setup

1. **Environment variables**

   Copy `.env.example` to `.env.local` and set:

   - `MONGODB_URI` – MongoDB connection string
   - `NEXTAUTH_SECRET` – e.g. `openssl rand -base64 32`
   - `NEXTAUTH_URL` – e.g. `http://localhost:3000`
   - `OPENAI_API_KEY` – OpenAI API key

2. **Install and run**

   ```bash
   npm install
   npm run dev
   ```

3. **Seed database**

   ```bash
   npm run seed
   ```

   Creates:

   - Super user: `admin@example.com` / `admin123` (isAdmin, not banned)
   - One profile (Jane Doe)
   - One default resume template (Handlebars HTML)
   - One default prompt for generation

4. **Use the app**

   - User: register at `/auth`, then have an admin unban and assign profiles/templates. Login and use Dashboard, Applications, Generate Resume.
   - Admin: login at `/admin/auth` with the seed super user. Manage users, profiles, prompts, and templates at `/admin/*`.

## Scripts

- `npm run dev` – development server
- `npm run build` – production build
- `npm run start` – production server
- `npm run seed` – seed DB with initial data

## Tech stack

- Next.js 16 (App Router)
- Tailwind CSS 4
- NextAuth (credentials, JWT)
- MongoDB (native driver, no Prisma)
- OpenAI (gpt-4o-mini)
- Handlebars (resume templates)
- Monaco Editor (JSON/HTML editing in admin)
- Recharts (dashboard)
- jsPDF + html2canvas (PDF), docx (DOCX)
