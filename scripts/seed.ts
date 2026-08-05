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
  <title>{{info.name}} - Resume</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; color: #222; line-height: 1.6; background: #f5f5f5; padding: 40px; }
    .resume { max-width: 900px; margin: auto; background: #fff; padding: 40px; }
    h1 { font-size: 32px; margin-bottom: 4px; }
    h2 { font-size: 18px; color: #555; margin-bottom: 12px; }
    h3 { font-size: 16px; margin-top: 16px; }
    .contact { font-size: 14px; color: #444; margin-bottom: 24px; }
    section { margin-top: 32px; }
    .section-title { font-size: 16px; font-weight: bold; border-bottom: 1px solid #ddd; padding-bottom: 4px; margin-bottom: 12px; text-transform: uppercase; }
    .summary, .experience-description, .education-summary, .certification-summary { white-space: pre-line; font-size: 14px; }
    .skill-category { font-weight: bold; }
    ul { margin: 6px 0 0 18px; }
    .meta { font-size: 13px; color: #666; }
  </style>
</head>
<body>
  <main class="resume">
    <header>
      <h1>{{info.name}}</h1>
      <h2>{{info.title}}</h2>
      <div class="contact">{{info.location}} | {{info.email}} | {{info.phone}} | {{info.linkedin}}</div>
    </header>
    {{#if summary}}
    <section>
      <div class="section-title">Summary</div>
      <p class="summary">{{summary}}</p>
    </section>
    {{/if}}
    {{#if skills}}
    <section>
      <div class="section-title">Skills</div>
      {{#each skills}}
      <div class="skill-item">
        <span class="skill-category">{{category}}</span>
        <ul>{{#each skills}}<li>{{this}}</li>{{/each}}</ul>
      </div>
      {{/each}}
    </section>
    {{/if}}
    {{#if experience}}
    <section>
      <div class="section-title">Experience</div>
      {{#each experience}}
      <div class="experience-item">
        <h3>{{title}} — {{company}}</h3>
        <div class="meta">{{location}} | {{startDate}} – {{endDate}}</div>
        <p class="experience-description">{{description}}</p>
      </div>
      {{/each}}
    </section>
    {{/if}}
    {{#if education}}
    <section>
      <div class="section-title">Education</div>
      {{#each education}}
      <div class="education-item">
        <h3>{{degree}}</h3>
        <div class="meta">{{school}} | {{startDate}} – {{endDate}}</div>
        <p class="education-summary">{{summary}}</p>
      </div>
      {{/each}}
    </section>
    {{/if}}
    {{#if certifications}}
    <section>
      <div class="section-title">Certifications</div>
      {{#each certifications}}
      <div class="certification-item">
        <h3>{{name}}</h3>
        <div class="meta">{{issuer}} | {{date}}</div>
        <p class="certification-summary">{{summary}}</p>
      </div>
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
        isAdmin: true,
        createdAt: now,
        updatedAt: now,
      });
      console.log("Created super user: admin@example.com / admin123");
    }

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
