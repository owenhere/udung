import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import bcrypt from "bcryptjs";
import { DEFAULT_PROFILE_ROLES } from "@/lib/job-role";

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) {
  console.error("Missing MONGODB_URI in environment");
  process.exit(1);
}

const DEFAULT_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{{info.name}} — Resume</title>
  <style>
:root {
  --text: #0f172a;
  --body: #1e293b;
  --muted: #64748b;
  --line: #cbd5e1;
  --accent: #1d4ed8;
  --soft: #f8fafc;
  --white: #ffffff;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 36px 40px;
  font-family: Calibri, "Segoe UI", Arial, Helvetica, sans-serif;
  font-size: 11pt;
  line-height: 1.4;
  color: var(--body);
  background: var(--white);
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.resume {
  max-width: 8.5in;
  margin: 0 auto;
}

/* ===== HEADER ===== */
header {
  text-align: center;
  margin-bottom: 14px;
  padding-bottom: 12px;
  border-bottom: 2px solid var(--text);
}
header h1 {
  margin: 0;
  font-size: 22pt;
  font-weight: 700;
  letter-spacing: 0.2px;
  color: var(--text);
  line-height: 1.15;
}
header .title {
  margin: 4px 0 0;
  font-size: 12pt;
  font-weight: 600;
  color: var(--accent);
  letter-spacing: 0.15px;
}
.contact {
  margin-top: 8px;
  font-size: 10pt;
  color: var(--body);
  line-height: 1.5;
}
.contact a {
  color: var(--body);
  text-decoration: none;
}
.contact .dot {
  color: var(--muted);
  padding: 0 3px;
}

/* ===== SECTIONS ===== */
section {
  margin-top: 13px;
}
section h2 {
  margin: 0 0 7px;
  padding-bottom: 3px;
  font-size: 11pt;
  font-weight: 700;
  letter-spacing: 1.1px;
  text-transform: uppercase;
  color: var(--text);
  border-bottom: 1.5px solid var(--text);
}

/* ===== SUMMARY ===== */
.summary {
  margin: 0;
  font-size: 10.5pt;
  line-height: 1.45;
  color: var(--body);
  text-align: left;
}

/* ===== EXPERIENCE / PROJECTS ===== */
.job,
.project,
.edu,
.cert {
  margin: 0 0 11px;
}
.job:last-child,
.project:last-child,
.edu:last-child,
.cert:last-child {
  margin-bottom: 0;
}
.row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
}
.job h3,
.project h3,
.edu h3,
.cert h3 {
  margin: 0;
  font-size: 11pt;
  font-weight: 700;
  color: var(--text);
}
.dates {
  flex-shrink: 0;
  font-size: 10pt;
  font-weight: 600;
  color: var(--muted);
  white-space: nowrap;
}
.subline {
  margin: 1px 0 0;
  font-size: 10.5pt;
  color: var(--body);
}
.subline .org {
  font-weight: 700;
  color: var(--accent);
}
.subline .dot {
  color: var(--muted);
  padding: 0 4px;
}

/* Real bullets — copy/paste + ATS friendly */
ul.bullets {
  margin: 5px 0 0;
  padding: 0 0 0 18px;
  list-style-type: disc;
  color: var(--text);
}
ul.bullets li {
  margin: 0 0 3.5px;
  padding: 0;
  font-size: 10.5pt;
  line-height: 1.4;
  color: var(--body);
  text-align: left;
}
ul.bullets li::marker {
  color: var(--text);
}

/* ===== EDUCATION ===== */
.edu .subline .org {
  color: var(--accent);
  font-weight: 600;
}

/* ===== SKILLS (single-line rows for ATS) ===== */
.skills p {
  margin: 0 0 4px;
  font-size: 10.5pt;
  line-height: 1.4;
  color: var(--body);
}
.skills p:last-child { margin-bottom: 0; }
.skills .label {
  font-weight: 700;
  color: var(--text);
}

/* ===== CERTIFICATIONS ===== */
.cert .subline {
  color: var(--accent);
  font-weight: 500;
}
.cert .subline .dot {
  color: var(--accent);
}

.project .tech {
  margin-top: 2px;
  font-size: 10pt;
  color: var(--muted);
}

@media print {
  body { padding: 0.45in 0.55in; }
  a { color: inherit !important; text-decoration: none; }
  header { border-bottom-color: #000; }
  section h2 { border-bottom-color: #000; }
}
@media (max-width: 640px) {
  body { padding: 18px 14px; }
  header h1 { font-size: 18pt; }
  .row { flex-direction: column; gap: 1px; }
  .dates { white-space: normal; }
}
  </style>
</head>
<body>
  <main class="resume">

    <header>
      <h1>{{info.name}}</h1>
      {{#if info.title}}<p class="title">{{info.title}}</p>{{/if}}
      <p class="contact">
        {{#if info.location}}{{info.location}}{{/if}}{{#if info.email}}{{#if info.location}} | {{/if}}<a href="mailto:{{info.email}}">{{info.email}}</a>{{/if}}{{#if info.phone}}{{#if info.location}}{{#if info.email}} | {{else}} | {{/if}}{{else}}{{#if info.email}} | {{/if}}{{/if}}{{info.phone}}{{/if}}{{#if info.linkedin}}{{#if info.location}}{{#if info.email}} | {{else}}{{#if info.phone}} | {{else}} | {{/if}}{{/if}}{{else}}{{#if info.email}}{{#if info.phone}} | {{else}} | {{/if}}{{else}}{{#if info.phone}} | {{/if}}{{/if}}{{/if}}<a href="{{info.linkedin}}" target="_blank" rel="noopener noreferrer">{{info.linkedin}}</a>{{/if}}
      </p>
    </header>

    {{#if summary}}
    <section>
      <h2>Professional Summary</h2>
      <p class="summary">{{summary}}</p>
    </section>
    {{/if}}

    {{#if experience.length}}
    <section>
      <h2>Professional Experience</h2>
      {{#each experience}}
      <article class="job">
        <div class="row">
          <h3>{{title}}</h3>
          <span class="dates">{{startDate}} – {{endDate}}</span>
        </div>
        <p class="subline">
          <span class="org">{{company}}</span>{{#if location}}<span class="dot"> • </span><span>{{location}}</span>{{/if}}
        </p>
        {{#if descriptionLines.length}}
        <ul class="bullets">
          {{#each descriptionLines}}
          <li>{{this}}</li>
          {{/each}}
        </ul>
        {{else if description}}
        <ul class="bullets">
          <li>{{description}}</li>
        </ul>
        {{/if}}
      </article>
      {{/each}}
    </section>
    {{/if}}

    {{#if education.length}}
    <section>
      <h2>Education</h2>
      {{#each education}}
      <article class="edu">
        <div class="row">
          <h3>{{degree}}</h3>
          {{#if startDate}}<span class="dates">{{startDate}}{{#if endDate}} – {{endDate}}{{/if}}</span>{{/if}}
        </div>
        <p class="subline">
          <span class="org">{{school}}</span>{{#if location}}<span class="dot"> • </span><span>{{location}}</span>{{/if}}
        </p>
      </article>
      {{/each}}
    </section>
    {{/if}}

    {{#if skills.length}}
    <section class="skills">
      <h2>Technical Skills</h2>
      {{#each skills}}
      <p><span class="label">{{category}}:</span> {{#each skills}}{{this}}{{#unless @last}}, {{/unless}}{{/each}}</p>
      {{/each}}
    </section>
    {{/if}}

    {{#if projects.length}}
    <section>
      <h2>Projects</h2>
      {{#each projects}}
      <article class="project">
        <h3>{{name}}</h3>
        {{#if context}}<p class="subline"><span class="org">{{context}}</span></p>{{/if}}
        {{#if technologies.length}}
        <p class="tech">{{#each technologies}}{{this}}{{#unless @last}}, {{/unless}}{{/each}}</p>
        {{/if}}
        {{#if descriptionLines.length}}
        <ul class="bullets">
          {{#each descriptionLines}}
          <li>{{this}}</li>
          {{/each}}
        </ul>
        {{else if description}}
        <ul class="bullets">
          <li>{{description}}</li>
        </ul>
        {{/if}}
      </article>
      {{/each}}
    </section>
    {{/if}}

    {{#if certifications.length}}
    <section>
      <h2>Certifications</h2>
      {{#each certifications}}
      <article class="cert">
        <h3>{{name}}</h3>
        <p class="subline">
          {{#if issuer}}<span>{{issuer}}</span>{{/if}}{{#if issuer}}{{#if date}}<span class="dot"> • </span>{{/if}}{{/if}}{{#if date}}<span>{{date}}</span>{{/if}}
        </p>
      </article>
      {{/each}}
    </section>
    {{/if}}

  </main>
</body>
</html>
`;

const DEFAULT_PROMPT = `You are an expert resume and cover letter writer. Given a candidate's profile and a job description, generate:
1. A tailored resume (as JSON with keys: info, summary, skills, education, experience, certifications) that highlights relevant experience and skills for the job.
2. A professional cover letter (plain text) that connects the candidate's background to the role.
3. A brief interest statement (plain text) explaining why the candidate is interested in this company/role.

Respond with valid JSON only: { "resume": ResumeData, "coverLetter": string, "interestStatement": string }`;

async function seed() {
  const client = new MongoClient(MONGODB_URI!);
  try {
    await client.connect();
    const db = client.db();

    const usersCol = db.collection("users");
    const existingUser = await usersCol.findOne({ email: "admin@example.com" });
    if (existingUser) {
      console.log("Super user already exists (admin@example.com). Skipping user seed.");
    } else {
      const hashed = await bcrypt.hash("admin123", 10);
      const now = new Date();
      await usersCol.insertOne({
        email: "admin@example.com",
        password: hashed,
        accessibleProfiles: [],
        accessibleTemplates: [],
        banned: false,
        role: "admin",
        isAdmin: true,
        createdAt: now,
        updatedAt: now,
      });
      console.log("Created super user: admin@example.com / admin123");
    }

    // Backfill role for legacy users
    await usersCol.updateMany(
      { role: { $exists: false }, isAdmin: true },
      { $set: { role: "admin" } }
    );
    await usersCol.updateMany(
      { role: { $exists: false }, isAdmin: { $ne: true } },
      { $set: { role: "caller", isAdmin: false } }
    );

    const profilesCol = db.collection("profiles");
    const profileCount = await profilesCol.countDocuments();
    let profileId: ObjectId;
    if (profileCount === 0) {
      const now = new Date();
      const profileDoc = {
        profile: {
          info: {
            name: "Jane Doe",
            title: "Software Engineer",
            location: "San Francisco, CA",
            email: "jane@example.com",
            phone: "(555) 123-4567",
            linkedin: "https://linkedin.com/in/janedoe",
          },
          summary: "Experienced software engineer with 5+ years building web applications.",
          skills: [
            { category: "Languages", skills: ["JavaScript", "TypeScript", "Python"] },
            { category: "Frameworks", skills: ["React", "Next.js", "Node.js"] },
          ],
          education: [
            {
              degree: "B.S. Computer Science",
              school: "University of Example",
              startDate: "2015",
              endDate: "2019",
              summary: "Graduated with honors.",
            },
          ],
          experience: [
            {
              title: "Senior Software Engineer",
              company: "Tech Corp",
              location: "San Francisco, CA",
              startDate: "2020",
              endDate: "Present",
              description: "Led frontend team. Built scalable web apps.",
            },
          ],
          certifications: [
            {
              name: "AWS Certified Developer",
              issuer: "Amazon",
              date: "2022",
              summary: "Associate level.",
            },
          ],
        },
        roles: [],
        useForJobSave: true,
        createdAt: now,
        updatedAt: now,
      };
      const result = await profilesCol.insertOne(profileDoc);
      profileId = result.insertedId;
      console.log("Created 1 profile:", profileId.toString());
    } else {
      const first = await profilesCol.findOne();
      profileId = first!._id as ObjectId;
      console.log("Profiles already exist. Using first profile:", profileId.toString());
    }

    const templatesCol = db.collection("templates");
    const templateCount = await templatesCol.countDocuments();
    let templateId: ObjectId;
    if (templateCount === 0) {
      const now = new Date();
      const result = await templatesCol.insertOne({
        name: "Default Resume",
        template: DEFAULT_TEMPLATE,
        createdAt: now,
        updatedAt: now,
      });
      templateId = result.insertedId;
      console.log("Created 1 template:", templateId.toString());
    } else {
      const first = await templatesCol.findOne();
      templateId = first!._id as ObjectId;
      console.log("Templates already exist. Using first template:", templateId.toString());
    }

    const promptsCol = db.collection("prompts");
    const promptCount = await promptsCol.countDocuments();
    if (promptCount === 0) {
      const now = new Date();
      await promptsCol.insertOne({
        name: "Default Prompt",
        prompt: DEFAULT_PROMPT,
        default: true,
        createdAt: now,
        updatedAt: now,
      });
      console.log("Created 1 default prompt.");
    } else {
      console.log("Prompts already exist.");
    }

    const profileRolesCol = db.collection("profile_roles");
    const existingRoleNames = new Set(
      (await profileRolesCol.find({}).project({ name: 1 }).toArray()).map(
        (d) => String((d as { name?: string }).name || "")
      )
    );
    const rolesToInsert = DEFAULT_PROFILE_ROLES.filter(
      (name) => !existingRoleNames.has(name)
    );
    if (rolesToInsert.length > 0) {
      const now = new Date();
      await profileRolesCol.insertMany(
        rolesToInsert.map((name) => ({
          name,
          sortOrder: DEFAULT_PROFILE_ROLES.indexOf(name),
          createdAt: now,
        }))
      );
      console.log(`Seeded ${rolesToInsert.length} profile role(s).`);
    } else {
      console.log("Profile roles already exist.");
    }

    // Ensure all profiles have a roles array field.
    await profilesCol.updateMany(
      { roles: { $exists: false } },
      { $set: { roles: [] } }
    );
    // Default: use for job save unless explicitly set.
    await profilesCol.updateMany(
      { useForJobSave: { $exists: false } },
      { $set: { useForJobSave: true } }
    );

    const superUser = await usersCol.findOne({ email: "admin@example.com" });
    if (superUser && (superUser.accessibleProfiles?.length ?? 0) === 0) {
      await usersCol.updateOne(
        { email: "admin@example.com" },
        {
          $set: {
            accessibleProfiles: [profileId],
            accessibleTemplates: [templateId],
            updatedAt: new Date(),
          },
        }
      );
      console.log("Assigned profile and template to super user.");
    }

    console.log("Seed completed.");
  } finally {
    await client.close();
  }
}

seed().catch((e) => {
  console.error(e);
  process.exit(1);
});
